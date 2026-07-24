import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { Controller, Get, Injectable, type INestApplication } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { MembershipsRepository } from '../../modules/orgs/memberships.repository.js';
import type { OrgMembership, OrgRole } from '../../modules/orgs/orgs.types.js';
import { CurrentUser } from '../decorators/current-user.decorator.js';
import { Public } from '../decorators/public.decorator.js';
import { Roles } from '../decorators/roles.decorator.js';
import { HttpExceptionFilter } from '../filters/http-exception.filter.js';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import { RolesGuard } from '../guards/roles.guard.js';
import { currentOrgId } from '../context/org-context.js';
import type { AuthenticatedUser, JwtPayload } from '../types/auth.types.js';
import { OrgScopeInterceptor } from './org-scope.interceptor.js';

const SECRET = 'test-secret-at-least-sixteen-chars-long';

const ORG_A = 'org-acme';
const ORG_B = 'org-globex';
const ORG_C = 'org-initech';
const USER = 'user-jane';

/**
 * Stand-in for any tenant-scoped repository. It reads its partition from the
 * ambient scope exactly the way PostgresBaseRepository does — `currentOrgId()`,
 * never an argument — so "which org's rows come back" is decided by the request
 * pipeline under test and not by anything the handler passes in.
 *
 * The `await` before the read is deliberate: it forces the ALS store to survive
 * an async continuation, which is the property that actually breaks if the
 * interceptor establishes its scope in the wrong place.
 */
@Injectable()
class TenantDocsRepository {
  private readonly byOrg = new Map<string, string[]>([
    [ORG_A, ['acme-quarterly-plan']],
    [ORG_B, ['globex-quarterly-plan']],
    [ORG_C, ['initech-quarterly-plan']],
  ]);

  async list(): Promise<string[]> {
    await Promise.resolve();
    const orgId = currentOrgId();
    await new Promise((r) => setTimeout(r, 1));
    return this.byOrg.get(orgId) ?? [];
  }
}

@Controller('probe')
class ProbeController {
  constructor(private readonly docs: TenantDocsRepository) {}

  /** A tenant-scoped read — the thing an identity token must not be able to do. */
  @Get('docs')
  docsForCurrentOrg() {
    return this.docs.list();
  }

  /** Identity-only: touches nothing tenant-scoped, so any token type works. */
  @Get('whoami')
  whoami(@CurrentUser() user: AuthenticatedUser) {
    return user;
  }

  @Get('staff')
  @Roles('owner', 'admin')
  staffOnly() {
    return { ok: true };
  }

  @Get('owner')
  @Roles('owner')
  ownerOnly() {
    return { ok: true };
  }

  @Public()
  @Get('open')
  open() {
    return { ok: true };
  }
}

function membership(orgId: string, over: Partial<OrgMembership> = {}): OrgMembership {
  return {
    id: `${orgId}:${USER}`,
    orgId,
    userId: USER,
    email: 'jane@acme.com',
    role: 'member',
    status: 'active',
    joinedAt: '2026-01-01T00:00:00.000Z',
    tokenVersion: 1,
    ...over,
  };
}

describe('per-request org scope (guard → interceptor → handler)', () => {
  let app: INestApplication;
  let jwt: JwtService;
  let memberships: MembershipsRepository;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: SECRET, signOptions: { expiresIn: '1h' } })],
      controllers: [ProbeController],
      providers: [
        TenantDocsRepository,
        MembershipsRepository,
        // The real chain, in the real order: authenticate → authorize → scope.
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: APP_INTERCEPTOR, useClass: OrgScopeInterceptor },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    // Same filter as production, so the status codes asserted below are the
    // ones a real client would see.
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();

    jwt = app.get(JwtService);
    memberships = app.get(MembershipsRepository);

    // Jane belongs to A (owner) and B (member). She has NO membership of C.
    await memberships.create(membership(ORG_A, { role: 'owner' }));
    await memberships.create(membership(ORG_B, { role: 'member' }));
  });

  afterEach(async () => {
    await app?.close();
  });

  const identityToken = () =>
    jwt.signAsync({ typ: 'idn', sub: USER, email: 'jane@acme.com' } satisfies JwtPayload);

  const orgToken = (orgId: string, role: OrgRole, tv: number) =>
    jwt.signAsync({
      typ: 'org',
      sub: USER,
      email: 'jane@acme.com',
      org: orgId,
      role,
      tv,
    } satisfies JwtPayload);

  const get = (path: string, token: string) =>
    request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${token}`);

  describe('identity tokens', () => {
    it('authenticate, but resolve to identity alone — no org, no role', async () => {
      const res = await get('/probe/whoami', await identityToken()).expect(200);
      expect(res.body).toEqual({ id: USER, email: 'jane@acme.com' });
    });

    it('CANNOT reach a tenant-scoped read', async () => {
      const res = await get('/probe/docs', await identityToken());

      // No scope was established, so `currentOrgId()` threw. That surfaces as a
      // 500 rather than a 4xx because it IS a server-side programming error —
      // a handler asked for tenant data on a request that has no tenant. The
      // security property being pinned here is the one that matters: the
      // request is refused and no tenant's rows are in the response.
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toContain('quarterly-plan');
      expect(res.body).toMatchObject({ success: false });
    });
  });

  describe('org tokens', () => {
    it('see their own org', async () => {
      const res = await get('/probe/docs', await orgToken(ORG_A, 'owner', 1)).expect(200);
      expect(res.body).toEqual(['acme-quarterly-plan']);
    });

    /**
     * ── THE ACCEPTANCE CRITERION ──────────────────────────────────────────
     * The same human, the same process, two tokens. Each request must see
     * exactly one tenant's rows, through the real HTTP path — guard, global
     * interceptor, controller, repository.
     */
    it('an org-A token cannot read org B, and vice versa', async () => {
      const a = await get('/probe/docs', await orgToken(ORG_A, 'owner', 1)).expect(200);
      const b = await get('/probe/docs', await orgToken(ORG_B, 'member', 1)).expect(200);

      expect(a.body).toEqual(['acme-quarterly-plan']);
      expect(b.body).toEqual(['globex-quarterly-plan']);
      expect(JSON.stringify(a.body)).not.toContain('globex');
      expect(JSON.stringify(b.body)).not.toContain('acme');
    });

    it('keeps concurrent requests for different orgs apart', async () => {
      // The failure mode a module-level "current org" variable would have: two
      // in-flight requests interleaving across their awaits. Fire them together.
      const [a, b, a2] = await Promise.all([
        get('/probe/docs', await orgToken(ORG_A, 'owner', 1)),
        get('/probe/docs', await orgToken(ORG_B, 'member', 1)),
        get('/probe/docs', await orgToken(ORG_A, 'owner', 1)),
      ]);
      expect(a.body).toEqual(['acme-quarterly-plan']);
      expect(a2.body).toEqual(['acme-quarterly-plan']);
      expect(b.body).toEqual(['globex-quarterly-plan']);
    });

    it('rejects a token for an org the caller does not belong to', async () => {
      // Signed, unexpired, and naming a real org with real rows in it. The only
      // thing standing between it and Initech's data is the membership lookup.
      const res = await get('/probe/docs', await orgToken(ORG_C, 'owner', 1)).expect(401);
      expect(JSON.stringify(res.body)).not.toContain('initech-quarterly-plan');
    });

    it('resolves the role from the STORED membership, not the token claim', async () => {
      // A token claiming `owner` in B, where Jane is only a member. The claim is
      // signed — it is our own key — so this is the "stale/forged claim" case.
      const res = await get('/probe/whoami', await orgToken(ORG_B, 'owner', 1)).expect(200);
      expect(res.body.role).toBe('member');
    });
  });

  describe('revocation', () => {
    it('rejects a token whose tokenVersion is behind the membership', async () => {
      const stale = await orgToken(ORG_A, 'owner', 1);
      await get('/probe/docs', stale).expect(200);

      // What a role change / removal does: bump the counter.
      await memberships.update(`${ORG_A}:${USER}`, { tokenVersion: 2 });

      await get('/probe/docs', stale).expect(401);
    });

    it('rejects a token whose tokenVersion is ahead of the membership', async () => {
      // Not a real-world sequence, but it pins that the comparison is equality
      // rather than "at least" — a forged high `tv` must not sail through.
      await get('/probe/docs', await orgToken(ORG_A, 'owner', 99)).expect(401);
    });

    it('a bump in one org leaves the caller signed in to their other org', async () => {
      const aToken = await orgToken(ORG_A, 'owner', 1);
      const bToken = await orgToken(ORG_B, 'member', 1);

      await memberships.update(`${ORG_A}:${USER}`, { tokenVersion: 2 });

      await get('/probe/docs', aToken).expect(401);
      // The whole reason tokenVersion lives on the membership and not the User.
      await get('/probe/docs', bToken).expect(200);
    });
  });

  describe('deactivation', () => {
    it('rejects a deactivated membership', async () => {
      await memberships.update(`${ORG_A}:${USER}`, { status: 'deactivated' });
      await get('/probe/docs', await orgToken(ORG_A, 'owner', 1)).expect(401);
    });

    it('does NOT affect the same person in another org', async () => {
      await memberships.update(`${ORG_A}:${USER}`, { status: 'deactivated' });

      await get('/probe/docs', await orgToken(ORG_A, 'owner', 1)).expect(401);
      const b = await get('/probe/docs', await orgToken(ORG_B, 'member', 1)).expect(200);
      expect(b.body).toEqual(['globex-quarterly-plan']);
    });
  });

  describe('@Roles through the real guard chain', () => {
    // Also a regression test on global-guard ORDER: if RolesGuard ran before
    // JwtAuthGuard, `req.user` would be unset and every one of these would 403.
    it('allows owner where owner|admin is required', async () => {
      await get('/probe/staff', await orgToken(ORG_A, 'owner', 1)).expect(200);
    });

    it('denies member where owner|admin is required', async () => {
      await get('/probe/staff', await orgToken(ORG_B, 'member', 1)).expect(403);
    });

    it('denies admin where owner alone is required', async () => {
      await memberships.update(`${ORG_B}:${USER}`, { role: 'admin', tokenVersion: 2 });
      await get('/probe/owner', await orgToken(ORG_B, 'admin', 2)).expect(403);
      await get('/probe/staff', await orgToken(ORG_B, 'admin', 2)).expect(200);
    });

    it('denies an identity token with a "choose an org" message, not a bare 403', async () => {
      const res = await get('/probe/staff', await identityToken()).expect(403);
      expect(res.body.error).toContain('switch-org');
    });
  });

  describe('@Public()', () => {
    it('still bypasses the guard entirely, with no token at all', async () => {
      await request(app.getHttpServer()).get('/probe/open').expect(200);
    });

    it('gets no org scope — a public route is not a tenant route', async () => {
      const res = await request(app.getHttpServer()).get('/probe/docs');
      expect(res.status).toBe(401);
    });
  });
});
