import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'node:crypto';
import { currentOrgContextOrNull } from '../../common/context/org-context.js';
import type { AuthenticatedUser, JwtPayload } from '../../common/types/auth.types.js';
import { OtpStore } from '../auth/otp.store.js';
import { TokenService } from '../auth/token.service.js';
import type { TeamsService } from '../teams/teams.service.js';
import type { AppConfigService } from '../config/config.service.js';
import type { MailService } from '../mail/mail.service.js';
import { InvitesRepository } from '../orgs/invites.repository.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { Invite, Org, OrgMembership } from '../orgs/orgs.types.js';
import type { UsersService } from '../users/users.service.js';
import type { User } from '../users/users.types.js';
import { INVITE_TTL_DAYS, InvitesService } from './invites.service.js';

const SECRET = 'test-secret-at-least-sixteen-chars-long';
const ORG_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = 'user-owner';
const INVITEE = 'jane@acme.com';
const INVITEE_ID = 'user-jane';
const FRONTEND = 'https://app.ropeteam.ai';

const sha256 = (v: string): string => createHash('sha256').update(v).digest('hex');

function config(): AppConfigService {
  return {
    auth: { otpLength: 6, otpTtlSeconds: 600 },
    google: { frontendOrigin: FRONTEND },
    jira: { frontendOrigin: '' },
    bitbucket: { frontendOrigin: '' },
    corsOrigins: [],
  } as unknown as AppConfigService;
}

function org(over: Partial<Org> = {}): Org {
  return {
    id: ORG_ID,
    slug: 'acme',
    name: 'Acme Inc',
    autoJoinDomains: [],
    timezone: 'UTC',
    plan: 'free',
    seatLimit: 5,
    createdBy: OWNER_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

function actor(over: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    id: OWNER_ID,
    email: 'owner@acme.com',
    orgId: ORG_ID,
    role: 'owner',
    membershipId: `${ORG_ID}:${OWNER_ID}`,
    ...over,
  };
}

function membership(over: Partial<OrgMembership> = {}): OrgMembership {
  return {
    id: `${ORG_ID}:${INVITEE_ID}`,
    orgId: ORG_ID,
    userId: INVITEE_ID,
    email: INVITEE,
    role: 'member',
    status: 'active',
    joinedAt: '2026-01-01T00:00:00.000Z',
    tokenVersion: 1,
    ...over,
  };
}

/**
 * Records the ambient tenant scope at the moment of each write.
 *
 * The in-memory repositories do not enforce scoping (only the Postgres ones do),
 * so a spec built on them would happily pass with the `runInOrg` wrapper deleted
 * — and then 500 in production on the first accept. Capturing the scope here is
 * what makes that regression visible in a unit test.
 */
class ScopeRecordingMemberships extends MembershipsRepository {
  readonly scopesAtWrite: (string | null)[] = [];

  override async create(m: OrgMembership): Promise<OrgMembership> {
    this.scopesAtWrite.push(currentOrgContextOrNull()?.orgId ?? null);
    return super.create(m);
  }

  override async update(id: string, patch: Partial<OrgMembership>): Promise<OrgMembership | null> {
    this.scopesAtWrite.push(currentOrgContextOrNull()?.orgId ?? null);
    return super.update(id, patch);
  }
}

interface Harness {
  service: InvitesService;
  invites: InvitesRepository;
  memberships: ScopeRecordingMemberships;
  orgs: OrgsRepository;
  otps: OtpStore;
  jwt: JwtService;
  teams: TeamsService;
  /** Pretend the invited team was deleted between invitation and acceptance. */
  teamGone: () => void;
  /** Every acceptUrl handed to the mail transport, in send order. */
  sentInviteUrls: string[];
  /** The last OTP handed to the mail transport. */
  lastOtp: () => string | null;
  inviteMailFails: (reason: string | null) => void;
}

function build(): Harness {
  const invites = new InvitesRepository();
  const memberships = new ScopeRecordingMemberships();
  const orgs = new OrgsRepository();
  const otps = new OtpStore();
  const jwt = new JwtService({ secret: SECRET, signOptions: { expiresIn: '1h' } });

  const sentInviteUrls: string[] = [];
  let otp: string | null = null;
  let inviteFailure: string | null = null;

  const mail = {
    sendInvite: jest.fn(async (m: { acceptUrl: string }) => {
      if (inviteFailure) throw new Error(inviteFailure);
      sentInviteUrls.push(m.acceptUrl);
    }),
    sendOtp: jest.fn(async (m: { otp: string }) => {
      otp = m.otp;
    }),
  } as unknown as MailService;

  // The invitee's global identity. `ensureUser` is idempotent in the real
  // service; here it always resolves to the same deterministic row.
  const users = {
    ensureUser: jest.fn(async (email: string): Promise<User> => ({
      id: INVITEE_ID,
      email,
      role: 'member',
      status: 'pending',
      createdAt: '2026-01-01T00:00:00.000Z',
    })),
    markActive: jest.fn(async (id: string): Promise<User> => ({
      id,
      email: INVITEE,
      role: 'member',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
    })),
    findByIdOrNull: jest.fn(async (id: string): Promise<User | null> =>
      id === OWNER_ID
        ? {
            id: OWNER_ID,
            email: 'owner@acme.com',
            name: 'Ada Owner',
            role: 'admin',
            status: 'active',
            createdAt: '2026-01-01T00:00:00.000Z',
          }
        : null,
    ),
  } as unknown as UsersService;

  let teamExists = true;
  const teams = {
    attachInvitedMember: jest.fn(async () => teamExists),
  } as unknown as TeamsService;

  const service = new InvitesService(
    config(),
    invites,
    memberships,
    orgs,
    users,
    mail,
    otps,
    new TokenService(jwt),
    teams,
  );

  return {
    service,
    invites,
    memberships,
    orgs,
    otps,
    jwt,
    teams,
    teamGone: () => {
      teamExists = false;
    },
    sentInviteUrls,
    lastOtp: () => otp,
    inviteMailFails: (reason) => {
      inviteFailure = reason;
    },
  };
}

/** The raw token out of the emailed link — the only place it ever exists. */
const tokenFrom = (url: string): string => url.slice(url.lastIndexOf('/') + 1);

/** Invite one address and hand back the token that was mailed. */
async function inviteAndCaptureToken(h: Harness, email = INVITEE): Promise<string> {
  const before = h.sentInviteUrls.length;
  await h.service.createInvites(actor(), { emails: [email] });
  return tokenFrom(h.sentInviteUrls[before]);
}

describe('InvitesService — issuing', () => {
  let h: Harness;

  beforeEach(async () => {
    h = build();
    await h.orgs.create(org());
  });

  it('stores only the hash of the token, and mails the token itself', async () => {
    const token = await inviteAndCaptureToken(h);

    const [stored] = await h.invites.listPendingForOrg(ORG_ID);
    expect(stored.tokenHash).toBe(sha256(token));
    // The property this whole design rests on: nothing in the persisted row
    // equals — or contains — the secret. A database dump yields no invitations.
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it('never returns the token to the inviter', async () => {
    const res = await h.service.createInvites(actor(), { emails: [INVITEE] });
    const token = tokenFrom(h.sentInviteUrls[0]);

    expect(res.invited).toHaveLength(1);
    expect(JSON.stringify(res)).not.toContain(token);
    expect(JSON.stringify(res)).not.toContain(sha256(token));
  });

  it('mails a link at the configured frontend origin', async () => {
    await inviteAndCaptureToken(h);
    expect(h.sentInviteUrls[0]).toMatch(new RegExp(`^${FRONTEND}/invite/[A-Za-z0-9_-]{43}$`));
  });

  it('expires the invitation about a week out', async () => {
    await inviteAndCaptureToken(h);
    const [stored] = await h.invites.listPendingForOrg(ORG_ID);
    const days = (Date.parse(stored.expiresAt) - Date.parse(stored.createdAt)) / 86_400_000;
    expect(days).toBeCloseTo(INVITE_TTL_DAYS, 5);
  });

  it('issues a distinct token per address in one batch', async () => {
    await h.service.createInvites(actor(), { emails: [INVITEE, 'raj@acme.com'] });
    const [a, b] = h.sentInviteUrls.map(tokenFrom);
    expect(a).not.toBe(b);
  });

  it('skips (does not fail) an address that is already an active member', async () => {
    await h.memberships.create(membership());

    const res = await h.service.createInvites(actor(), { emails: [INVITEE, 'raj@acme.com'] });

    expect(res.skipped).toEqual([
      { email: INVITEE, reason: 'Already an active member of this organization.' },
    ]);
    expect(res.invited.map((i) => i.email)).toEqual(['raj@acme.com']);
  });

  it('skips an address that already has a pending invitation', async () => {
    await h.service.createInvites(actor(), { emails: [INVITEE] });
    const res = await h.service.createInvites(actor(), { emails: [INVITEE] });

    expect(res.invited).toEqual([]);
    expect(res.skipped[0].reason).toMatch(/pending invitation/);
  });

  it('discards the invitation when the email cannot be delivered', async () => {
    h.inviteMailFails('Resend 422: domain not verified');

    const res = await h.service.createInvites(actor(), { emails: [INVITEE] });

    expect(res.invited).toEqual([]);
    expect(res.failed[0].reason).toMatch(/domain not verified/);
    // Left pending, the undeliverable row would hold a seat AND block the retry
    // that fixes it ("already has a pending invitation").
    expect(await h.invites.listPendingForOrg(ORG_ID)).toEqual([]);
  });

  it('carries the teamId the inviter chose', async () => {
    await h.service.createInvites(actor(), { emails: [INVITEE], teamId: 'team-7' });
    const [view] = await h.service.listPending(ORG_ID);
    expect(view.teamId).toBe('team-7');
  });

  it('never exposes the token hash on the admin listing', async () => {
    await inviteAndCaptureToken(h);
    const [view] = await h.service.listPending(ORG_ID);
    expect(view).not.toHaveProperty('tokenHash');
  });
});

describe('InvitesService — who may invite whom', () => {
  let h: Harness;

  beforeEach(async () => {
    h = build();
    await h.orgs.create(org());
  });

  it('lets an owner invite an owner', async () => {
    const res = await h.service.createInvites(actor({ role: 'owner' }), {
      emails: [INVITEE],
      role: 'owner',
    });
    expect(res.invited[0].role).toBe('owner');
  });

  it('refuses an admin inviting an owner', async () => {
    await expect(
      h.service.createInvites(actor({ role: 'admin' }), { emails: [INVITEE], role: 'owner' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('lets an admin invite an admin', async () => {
    const res = await h.service.createInvites(actor({ role: 'admin' }), {
      emails: [INVITEE],
      role: 'admin',
    });
    expect(res.invited[0].role).toBe('admin');
  });

  it('refuses a caller with no org (an identity token)', async () => {
    await expect(
      h.service.createInvites({ id: OWNER_ID, email: 'owner@acme.com' }, { emails: [INVITEE] }),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('InvitesService — seat limit', () => {
  let h: Harness;

  beforeEach(() => {
    h = build();
  });

  it('counts active members AND outstanding invitations against the limit', async () => {
    await h.orgs.create(org({ seatLimit: 3 }));
    await h.memberships.create(membership({ id: `${ORG_ID}:a`, userId: 'a', email: 'a@acme.com' }));
    await h.service.createInvites(actor(), { emails: ['b@acme.com'] });

    // 1 active + 1 pending + 2 new = 4 > 3.
    await expect(
      h.service.createInvites(actor(), { emails: ['c@acme.com', 'd@acme.com'] }),
    ).rejects.toThrow(ConflictException);
  });

  it('says how many seats are in use, so the message is actionable', async () => {
    await h.orgs.create(org({ seatLimit: 1 }));
    await h.memberships.create(membership());

    await expect(h.service.createInvites(actor(), { emails: ['raj@acme.com'] })).rejects.toThrow(
      /1 seat\(s\): 1 active/,
    );
  });

  it('counts the roster, not just who has signed in', async () => {
    // The bug this pins: seats used to mean `active` memberships only, so an
    // org whose seat was already promised to somebody on the roster could
    // invite a second person into the same seat.
    await h.orgs.create(org({ seatLimit: 1 }));
    await h.memberships.create(membership({ status: 'invited' }));

    await expect(h.service.createInvites(actor(), { emails: ['raj@acme.com'] })).rejects.toThrow(
      /1 seat\(s\): 0 active, 1 on the roster/,
    );
  });

  it('allows a batch that exactly fills the remaining seats', async () => {
    await h.orgs.create(org({ seatLimit: 2 }));
    await h.memberships.create(membership());

    const res = await h.service.createInvites(actor(), { emails: ['raj@acme.com'] });
    expect(res.invited).toHaveLength(1);
  });

  it('re-checks at redemption, because seats can fill in between', async () => {
    await h.orgs.create(org({ seatLimit: 2 }));
    const token = await inviteAndCaptureToken(h);

    // Two other people join while the invitation sits in the invitee's inbox.
    await h.memberships.create(membership({ id: `${ORG_ID}:a`, userId: 'a', email: 'a@acme.com' }));
    await h.memberships.create(membership({ id: `${ORG_ID}:b`, userId: 'b', email: 'b@acme.com' }));

    await h.service.accept(token);
    await expect(h.service.accept(token, h.lastOtp() as string)).rejects.toThrow(/no seats left/);
  });
});

describe('InvitesService — preview', () => {
  let h: Harness;

  beforeEach(async () => {
    h = build();
    await h.orgs.create(org());
  });

  it('names the org, the inviter and the invited address', async () => {
    const token = await inviteAndCaptureToken(h);

    await expect(h.service.preview(token)).resolves.toMatchObject({
      orgName: 'Acme Inc',
      inviterName: 'Ada Owner',
      email: INVITEE,
    });
  });

  it('has no side effects — it neither sends a code nor consumes the invite', async () => {
    const token = await inviteAndCaptureToken(h);

    await h.service.preview(token);
    await h.service.preview(token);

    // A link unfurler hitting the URL must not spend the invitation.
    expect(h.lastOtp()).toBeNull();
    expect(await h.otps.get(INVITEE)).toBeNull();
    expect(await h.invites.listPendingForOrg(ORG_ID)).toHaveLength(1);
  });

  it('404s a bad token without revealing anything about the install', async () => {
    await inviteAndCaptureToken(h);

    const bad = h.service.preview('not-a-real-token');
    await expect(bad).rejects.toThrow(NotFoundException);
    // No org name, no slug, no "that org exists but…" — a stranger grinding
    // tokens learns nothing about which tenants are here.
    await expect(bad).rejects.toThrow(/This invitation link is not valid/);
    await expect(bad).rejects.not.toThrow(/Acme/);
  });

  it('answers a revoked invitation exactly as it answers a nonexistent one', async () => {
    const token = await inviteAndCaptureToken(h);
    const [stored] = await h.invites.listPendingForOrg(ORG_ID);
    await h.service.revoke(ORG_ID, stored.id);

    const revoked = await h.service.preview(token).catch((e: Error) => e.message);
    const missing = await h.service.preview('nope').catch((e: Error) => e.message);
    expect(revoked).toBe(missing);
  });
});

describe('InvitesService — accept', () => {
  let h: Harness;

  beforeEach(async () => {
    h = build();
    await h.orgs.create(org());
  });

  it('sends a code instead of creating a membership when no OTP is supplied', async () => {
    const token = await inviteAndCaptureToken(h);

    await expect(h.service.accept(token)).resolves.toEqual({
      requiresOtp: true,
      expiresInSeconds: 600,
    });
    // The whole point: a link click alone must never make somebody a member.
    expect(await h.memberships.listForOrg(ORG_ID)).toEqual([]);
    expect(h.lastOtp()).not.toBeNull();
  });

  it('refuses a wrong code, and leaves the invitation redeemable', async () => {
    const token = await inviteAndCaptureToken(h);
    await h.service.accept(token);

    await expect(h.service.accept(token, '000000')).rejects.toThrow('Invalid OTP');
    expect(await h.memberships.listForOrg(ORG_ID)).toEqual([]);
    expect(await h.invites.listPendingForOrg(ORG_ID)).toHaveLength(1);
  });

  it('refuses a code that was never issued', async () => {
    const token = await inviteAndCaptureToken(h);
    await expect(h.service.accept(token, '123456')).rejects.toThrow(/expired or never issued/);
  });

  it('creates an ACTIVE membership at tokenVersion 1 and burns the invitation', async () => {
    const token = await inviteAndCaptureToken(h);
    await h.service.accept(token);

    const res = await h.service.accept(token, h.lastOtp() as string);

    expect(res).toMatchObject({ requiresOtp: false, tokenType: 'Bearer', orgId: ORG_ID });
    const [row] = await h.memberships.listForOrg(ORG_ID);
    expect(row).toMatchObject({
      orgId: ORG_ID,
      userId: INVITEE_ID,
      email: INVITEE,
      role: 'member',
      status: 'active',
      tokenVersion: 1,
    });
    expect(await h.invites.listPendingForOrg(ORG_ID)).toEqual([]);
  });

  it('returns an org token that matches the row it just wrote', async () => {
    const token = await inviteAndCaptureToken(h);
    await h.service.accept(token);
    const res = await h.service.accept(token, h.lastOtp() as string);

    const payload = h.jwt.verify<JwtPayload>((res as { accessToken: string }).accessToken);
    const [row] = await h.memberships.listForOrg(ORG_ID);
    // A stale `tv` here would 401 on the newcomer's very first request — the
    // membership must be written BEFORE the token is minted.
    expect(payload).toMatchObject({
      typ: 'org',
      sub: INVITEE_ID,
      org: ORG_ID,
      role: 'member',
      tv: row.tokenVersion,
    });
  });

  it('writes the membership inside the invite’s tenant scope', async () => {
    const token = await inviteAndCaptureToken(h);
    await h.service.accept(token);
    await h.service.accept(token, h.lastOtp() as string);

    // Under Postgres an unscoped write throws outright; the in-memory repo would
    // silently accept it, so the scope is asserted directly.
    expect(h.memberships.scopesAtWrite).toEqual([ORG_ID]);
  });

  it('carries the invited role, not a default one', async () => {
    await h.service.createInvites(actor(), { emails: [INVITEE], role: 'admin' });
    const token = tokenFrom(h.sentInviteUrls[0]);
    await h.service.accept(token);
    const res = await h.service.accept(token, h.lastOtp() as string);

    expect(res).toMatchObject({ role: 'admin' });
    const payload = h.jwt.verify<JwtPayload>((res as { accessToken: string }).accessToken);
    expect(payload.role).toBe('admin');
  });

  it('reactivates a deactivated member and BUMPS the token version', async () => {
    await h.memberships.create(
      membership({
        status: 'deactivated',
        tokenVersion: 4,
        deactivatedAt: '2026-02-01T00:00:00.000Z',
      }),
    );
    const token = await inviteAndCaptureToken(h);
    await h.service.accept(token);
    await h.service.accept(token, h.lastOtp() as string);

    const [row] = await h.memberships.listForOrg(ORG_ID);
    expect(row.status).toBe('active');
    // Any token minted while they were out must die the moment the row changes.
    expect(row.tokenVersion).toBe(5);
  });

  it('surfaces the team the inviter picked', async () => {
    await h.service.createInvites(actor(), { emails: [INVITEE], teamId: 'team-7' });
    const token = tokenFrom(h.sentInviteUrls[0]);
    await h.service.accept(token);

    await expect(h.service.accept(token, h.lastOtp() as string)).resolves.toMatchObject({
      teamId: 'team-7',
    });
  });
});

describe('InvitesService — an invitation is single-use', () => {
  let h: Harness;

  beforeEach(async () => {
    h = build();
    await h.orgs.create(org());
  });

  it('refuses a token that has already been redeemed', async () => {
    const token = await inviteAndCaptureToken(h);
    await h.service.accept(token);
    await h.service.accept(token, h.lastOtp() as string);

    await expect(h.service.accept(token)).rejects.toThrow(NotFoundException);
    await expect(h.service.preview(token)).rejects.toThrow(NotFoundException);
  });

  it('refuses a revoked token', async () => {
    const token = await inviteAndCaptureToken(h);
    const [stored] = await h.invites.listPendingForOrg(ORG_ID);
    await h.service.revoke(ORG_ID, stored.id);

    await expect(h.service.accept(token)).rejects.toThrow(NotFoundException);
    expect(h.lastOtp()).toBeNull();
  });

  it('refuses an expired token', async () => {
    const token = await inviteAndCaptureToken(h);
    const [stored] = await h.invites.listPendingForOrg(ORG_ID);
    // Reach past listPendingForOrg (which filters expiry out) to age the row.
    await h.invites.update(stored.id, { expiresAt: '2020-01-01T00:00:00.000Z' });

    await expect(h.service.accept(token)).rejects.toThrow(NotFoundException);
  });

  it('refuses a second accept even with a fresh valid code', async () => {
    const token = await inviteAndCaptureToken(h);
    await h.service.accept(token);
    const otp = h.lastOtp() as string;
    await h.service.accept(token, otp);

    // Same token, an OTP the invitee can genuinely obtain — still refused,
    // because single-use is a property of the invitation, not of the code.
    await h.otps.set(INVITEE, sha256('999999'), 600);
    await expect(h.service.accept(token, '999999')).rejects.toThrow(NotFoundException);
  });
});

describe('InvitesService — revoke', () => {
  let h: Harness;

  beforeEach(async () => {
    h = build();
    await h.orgs.create(org());
  });

  it('sets revokedAt and drops the invitation off the pending list', async () => {
    await inviteAndCaptureToken(h);
    const [stored] = await h.invites.listPendingForOrg(ORG_ID);

    const view = await h.service.revoke(ORG_ID, stored.id);

    expect(view.revokedAt).toBeDefined();
    expect(await h.service.listPending(ORG_ID)).toEqual([]);
  });

  it('is idempotent', async () => {
    await inviteAndCaptureToken(h);
    const [stored] = await h.invites.listPendingForOrg(ORG_ID);

    const first = await h.service.revoke(ORG_ID, stored.id);
    const second = await h.service.revoke(ORG_ID, stored.id);
    expect(second.revokedAt).toBe(first.revokedAt);
  });

  it('refuses to revoke an invitation belonging to another org', async () => {
    await inviteAndCaptureToken(h);
    const [stored] = await h.invites.listPendingForOrg(ORG_ID);

    // The in-memory repository is not scope-enforcing, so the service's own
    // orgId comparison is what stops a cross-tenant revoke here.
    await expect(h.service.revoke('some-other-org', stored.id)).rejects.toThrow(NotFoundException);
  });

  it('refuses to revoke an accepted invitation', async () => {
    const token = await inviteAndCaptureToken(h);
    const [stored] = await h.invites.listPendingForOrg(ORG_ID);
    await h.service.accept(token);
    await h.service.accept(token, h.lastOtp() as string);

    await expect(h.service.revoke(ORG_ID, stored.id)).rejects.toThrow(ConflictException);
  });

  it('404s an unknown id', async () => {
    await expect(h.service.revoke(ORG_ID, 'no-such-invite')).rejects.toThrow(NotFoundException);
  });
});

describe('InvitesService — OTP attempt ceiling', () => {
  it('burns the code after too many wrong guesses', async () => {
    const h = build();
    await h.orgs.create(org());
    const token = await inviteAndCaptureToken(h);
    await h.service.accept(token);

    for (let i = 0; i < 5; i++) {
      await expect(h.service.accept(token, '000000')).rejects.toThrow('Invalid OTP');
    }
    await expect(h.service.accept(token, '000000')).rejects.toThrow(/Too many attempts/);
    // The real code is gone too — brute forcing costs you the invitation attempt.
    await expect(h.service.accept(token, h.lastOtp() as string)).rejects.toThrow(
      /expired or never issued/,
    );
  });
});

describe('InvitesService — invite type carries teamId structurally', () => {
  it('round-trips teamId through the repository', async () => {
    const h = build();
    await h.orgs.create(org());
    await h.service.createInvites(actor(), { emails: [INVITEE], teamId: 'team-9' });

    const [stored] = (await h.invites.listPendingForOrg(ORG_ID)) as (Invite & {
      teamId?: string;
    })[];
    expect(stored.teamId).toBe('team-9');
  });
});

describe('the team an invitation names', () => {
  // Live data when this was written: two team-scoped invitations accepted, and
  // the team they named had zero members. The teamId was stored on the invite
  // and echoed back in the accept response, but nothing ever applied it — so
  // everyone invited into a team arrived with "No team" beside their name.
  let h: Harness;
  beforeEach(async () => {
    h = build();
    await h.orgs.create(org());
  });

  const teamToken = async (h: Harness, teamId = 'team-1'): Promise<string> => {
    const before = h.sentInviteUrls.length;
    await h.service.createInvites(actor(), { emails: [INVITEE], teamId });
    return tokenFrom(h.sentInviteUrls[before]);
  };

  it('puts the invitee on that team when they accept', async () => {
    const token = await teamToken(h);
    await h.service.accept(token);
    await h.service.accept(token, h.lastOtp() as string);

    expect(h.teams.attachInvitedMember).toHaveBeenCalledTimes(1);
    const [teamId, userId] = (h.teams.attachInvitedMember as jest.Mock).mock.calls[0] as string[];
    expect(teamId).toBe('team-1');
    expect(userId).toBeTruthy();
  });

  it('touches no team when the invitation named none', async () => {
    const token = await inviteAndCaptureToken(h);
    await h.service.accept(token);
    await h.service.accept(token, h.lastOtp() as string);

    expect(h.teams.attachInvitedMember).not.toHaveBeenCalled();
  });

  it('still lets them join when the team was deleted meanwhile', async () => {
    // Losing the team is not a reason to lock someone out of the org.
    const token = await teamToken(h);
    h.teamGone();
    await h.service.accept(token);

    await expect(h.service.accept(token, h.lastOtp() as string)).resolves.toMatchObject({
      requiresOtp: false,
    });
  });

  it('adds the member inside the org scope, never unscoped', async () => {
    // TEAM is tenant-scoped like ORG_MEMBER, so the attach has to sit INSIDE
    // the same runInOrg wrapper — unscoped it would throw, which is the
    // fail-closed behaviour working rather than something to route around.
    const token = await teamToken(h);
    await h.service.accept(token);
    await h.service.accept(token, h.lastOtp() as string);

    expect(h.memberships.scopesAtWrite.length).toBeGreaterThan(0);
    for (const scope of h.memberships.scopesAtWrite) expect(scope).toBe(ORG_ID);
  });
});
