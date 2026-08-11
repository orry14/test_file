import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  BadRequestException,
  ForbiddenException,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { AppConfigService } from '../config/config.service.js';
import type { MailService } from '../mail/mail.service.js';
import { MailSuppressionStore } from '../mail/suppression.store.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { Org, OrgMembership, OrgRole } from '../orgs/orgs.types.js';
import type { UsersService } from '../users/users.service.js';
import type { User } from '../users/users.types.js';
import type { JwtPayload } from '../../common/types/auth.types.js';
import { AuthService } from './auth.service.js';
import { OtpStore } from './otp.store.js';
import { TokenService } from './token.service.js';

const SECRET = 'test-secret-at-least-sixteen-chars-long';
const EMAIL = 'jane@acme.com';
const USER_ID = 'user-jane';
const ORG_A = 'org-acme';
const ORG_B = 'org-globex';

function config(auth: Partial<AppConfigService['auth']> = {}): AppConfigService {
  const merged = {
    otpLength: 6,
    otpTtlSeconds: 600,
    allowedEmailDomains: ['acme.com'],
    openSignup: false,
    turnstileSecret: '',
    ...auth,
  };
  return {
    auth: merged,
    // The real service exposes this as an env-first getter; the mock mirrors
    // the resolved value so tests can flip the captcha gate per case.
    turnstileSecret: merged.turnstileSecret,
  } as unknown as AppConfigService;
}

function user(over: Partial<User> = {}): User {
  return {
    id: USER_ID,
    email: EMAIL,
    role: 'member',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

function org(id: string, slug: string, name: string): Org {
  return {
    id,
    slug,
    name,
    autoJoinDomains: [],
    timezone: 'UTC',
    plan: 'free',
    seatLimit: 50,
    createdBy: USER_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function membership(orgId: string, over: Partial<OrgMembership> = {}): OrgMembership {
  return {
    id: `${orgId}:${USER_ID}`,
    orgId,
    userId: USER_ID,
    email: EMAIL,
    role: 'member',
    status: 'active',
    joinedAt: '2026-01-01T00:00:00.000Z',
    tokenVersion: 1,
    ...over,
  };
}

interface Harness {
  service: AuthService;
  otps: OtpStore;
  memberships: MembershipsRepository;
  orgs: OrgsRepository;
  jwt: JwtService;
  suppressions: MailSuppressionStore;
  /** The OTP the mail transport was handed, or null when nothing was sent. */
  sentOtp: () => string | null;
}

function build(opts: { cfg?: AppConfigService; mailFails?: string } = {}): Harness {
  const otps = new OtpStore();
  const memberships = new MembershipsRepository();
  const orgs = new OrgsRepository();
  const suppressions = new MailSuppressionStore();
  const jwt = new JwtService({ secret: SECRET, signOptions: { expiresIn: '1h' } });

  let sent: string | null = null;
  const mail = {
    sendOtp: jest.fn(async (m: { otp: string }) => {
      if (opts.mailFails) throw new Error(opts.mailFails);
      sent = m.otp;
    }),
  } as unknown as MailService;

  const users = {
    ensureUser: jest.fn(async () => user({ status: 'pending' })),
    findByEmail: jest.fn(async () => user()),
    markActive: jest.fn(async () => user()),
  } as unknown as UsersService;

  const service = new AuthService(
    opts.cfg ?? config(),
    users,
    mail,
    otps,
    new TokenService(jwt),
    memberships,
    orgs,
    suppressions,
  );

  return { service, otps, memberships, orgs, jwt, suppressions, sentOtp: () => sent };
}

describe('AuthService — signup gate', () => {
  it('rejects a domain that is not on the allowlist', async () => {
    const { service } = build();
    await expect(service.signup('jane@evil.com')).rejects.toThrow(ForbiddenException);
  });

  it('accepts a domain that is', async () => {
    const { service } = build();
    await expect(service.signup(EMAIL)).resolves.toMatchObject({ message: 'OTP sent' });
  });

  // Empty-means-closed is right for a single-tenant install and wrong for a
  // multi-tenant one; the flag is what makes the difference explicit.
  it('an empty allowlist is CLOSED by default', async () => {
    const { service } = build({ cfg: config({ allowedEmailDomains: [] }) });
    await expect(service.signup('anyone@wherever.com')).rejects.toThrow(
      /No email domains are currently whitelisted/,
    );
  });

  it('an empty allowlist is OPEN when openSignup is set', async () => {
    const { service } = build({ cfg: config({ allowedEmailDomains: [], openSignup: true }) });
    await expect(service.signup('anyone@wherever.com')).resolves.toMatchObject({
      message: 'OTP sent',
    });
  });

  it('openSignup never widens a configured allowlist', async () => {
    const { service } = build({
      cfg: config({ allowedEmailDomains: ['acme.com'], openSignup: true }),
    });
    await expect(service.signup('jane@evil.com')).rejects.toThrow(ForbiddenException);
  });
});

describe('AuthService — OTP delivery failure', () => {
  it('discards the stored OTP and reports the failure', async () => {
    const { service, otps } = build({ mailFails: 'Resend 403: domain not verified' });

    await expect(service.signup(EMAIL)).rejects.toThrow(ServiceUnavailableException);
    // The bug this closes: the code was persisted, the send blew up, and a
    // valid-but-undeliverable credential was left behind for its whole TTL —
    // during which the user could neither use it nor replace it.
    expect(await otps.get(EMAIL)).toBeNull();
  });

  it('names the underlying failure so the caller knows to retry', async () => {
    const { service } = build({ mailFails: 'Resend 403: domain not verified' });
    await expect(service.signup(EMAIL)).rejects.toThrow(/domain not verified/);
    await expect(service.signup(EMAIL)).rejects.toThrow(/try again/);
  });

  it('keeps the OTP when the send succeeds', async () => {
    const { service, otps } = build();
    await service.signup(EMAIL);
    expect(await otps.get(EMAIL)).not.toBeNull();
  });
});

describe('AuthService — suppressed addresses', () => {
  const SUPPRESSION = {
    email: EMAIL,
    reason: 'mailbox does not exist',
    eventType: 'email.bounced',
    at: '2026-07-20T00:00:00.000Z',
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  it('refuses to issue an OTP to a suppressed address with a 422', async () => {
    const h = build();
    await h.suppressions.set(SUPPRESSION);

    // The old behaviour this closes: the send "succeeded", Resend dropped it,
    // and the user stared at an empty inbox. Now the refusal is explicit.
    await expect(h.service.signup(EMAIL)).rejects.toThrow(UnprocessableEntityException);
    await expect(h.service.signup(EMAIL)).rejects.toThrow(/can't receive email — contact support/);
  });

  it('blocks the resend path through the same issueOtp gate', async () => {
    const h = build();
    await h.suppressions.set(SUPPRESSION);
    await expect(h.service.requestOtp(EMAIL)).rejects.toThrow(UnprocessableEntityException);
  });

  it('neither stores a code nor touches the transport when refusing', async () => {
    const h = build();
    await h.suppressions.set(SUPPRESSION);

    await expect(h.service.signup(EMAIL)).rejects.toThrow(UnprocessableEntityException);
    expect(await h.otps.get(EMAIL)).toBeNull();
    expect(h.sentOtp()).toBeNull();
  });

  it('leaves clean addresses entirely unaffected', async () => {
    const h = build();
    await h.suppressions.set({ ...SUPPRESSION, email: 'someone-else@acme.com' });
    await expect(h.service.signup(EMAIL)).resolves.toMatchObject({ message: 'OTP sent' });
  });
});

describe('AuthService — signup captcha gate', () => {
  const realFetch = globalThis.fetch;

  /** Config for a public-signup install with Turnstile switched on. */
  const captchaOn = () =>
    config({ allowedEmailDomains: [], openSignup: true, turnstileSecret: 'ts-secret' });

  function stubVerify(status: number, body: unknown) {
    const mock = jest.fn(async (_url: string | URL | Request, _init?: RequestInit) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    }));
    globalThis.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('requires a captchaToken when Turnstile is configured and signup is open', async () => {
    const fetchMock = stubVerify(200, { success: true });
    const { service } = build({ cfg: captchaOn() });

    await expect(service.signup('anyone@wherever.com')).rejects.toThrow(BadRequestException);
    await expect(service.signup('anyone@wherever.com')).rejects.toThrow(/captchaToken/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('verifies the token with Cloudflare and proceeds on success', async () => {
    const fetchMock = stubVerify(200, { success: true });
    const { service } = build({ cfg: captchaOn() });

    await expect(service.signup('anyone@wherever.com', 'tok-1')).resolves.toMatchObject({
      message: 'OTP sent',
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(String(init?.body)).toContain('secret=ts-secret');
    expect(String(init?.body)).toContain('response=tok-1');
  });

  it('rejects with 400 when Cloudflare says the token is bad', async () => {
    stubVerify(200, { success: false, 'error-codes': ['invalid-input-response'] });
    const { service } = build({ cfg: captchaOn() });

    await expect(service.signup('anyone@wherever.com', 'tok-bad')).rejects.toThrow(
      /Captcha verification failed/,
    );
  });

  it('fails closed when the verification call itself blows up', async () => {
    globalThis.fetch = jest.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const { service } = build({ cfg: captchaOn() });

    await expect(service.signup('anyone@wherever.com', 'tok-1')).rejects.toThrow(
      /Captcha verification failed/,
    );
  });

  it('is inert when no Turnstile secret is configured — identical to today', async () => {
    const fetchMock = stubVerify(200, { success: true });
    const { service } = build({ cfg: config({ allowedEmailDomains: [], openSignup: true }) });

    await expect(service.signup('anyone@wherever.com')).resolves.toMatchObject({
      message: 'OTP sent',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is inert on a closed install even with a secret set — the allowlist is the gate', async () => {
    const fetchMock = stubVerify(200, { success: true });
    const { service } = build({ cfg: config({ turnstileSecret: 'ts-secret' }) });

    await expect(service.signup(EMAIL)).resolves.toMatchObject({ message: 'OTP sent' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('AuthService — verifyOtp', () => {
  let h: Harness;

  beforeEach(async () => {
    h = build();
    await h.orgs.create(org(ORG_A, 'acme', 'Acme Inc'));
    await h.orgs.create(org(ORG_B, 'globex', 'Globex'));
  });

  const signInPayload = async (): Promise<JwtPayload> => {
    await h.service.signup(EMAIL);
    const otp = h.sentOtp();
    const res = await h.service.verifyOtp(EMAIL, otp as string);
    return h.jwt.verify<JwtPayload>(res.accessToken);
  };

  it('issues an IDENTITY token — no org, no role, no token version', async () => {
    const payload = await signInPayload();
    expect(payload.typ).toBe('idn');
    expect(payload.sub).toBe(USER_ID);
    expect(payload.org).toBeUndefined();
    expect(payload.role).toBeUndefined();
    expect(payload.tv).toBeUndefined();
  });

  it('returns the orgs the caller can enter, so the client can route', async () => {
    await h.memberships.create(membership(ORG_A, { role: 'owner' }));
    await h.memberships.create(membership(ORG_B, { role: 'member' }));

    await h.service.signup(EMAIL);
    const res = await h.service.verifyOtp(EMAIL, h.sentOtp() as string);

    expect(res.memberships).toEqual([
      { orgId: ORG_A, slug: 'acme', name: 'Acme Inc', role: 'owner' as OrgRole },
      { orgId: ORG_B, slug: 'globex', name: 'Globex', role: 'member' as OrgRole },
    ]);
  });

  it('omits deactivated orgs but activates imported ones', async () => {
    await h.memberships.create(membership(ORG_A, { status: 'deactivated' }));
    await h.memberships.create(membership(ORG_B, { status: 'invited' }));

    await h.service.signup(EMAIL);
    const res = await h.service.verifyOtp(EMAIL, h.sentOtp() as string);

    // Deactivated stays a closed door; invited was a roster import, and the
    // verified OTP is the missing proof of email ownership.
    expect(res.memberships.map((m) => m.orgId)).toEqual([ORG_B]);
  });

  it('rejects a wrong code', async () => {
    await h.service.signup(EMAIL);
    await expect(h.service.verifyOtp(EMAIL, '000000')).rejects.toThrow('Invalid OTP');
  });
});

describe('AuthService — switchOrg', () => {
  let h: Harness;
  const caller = { id: USER_ID, email: EMAIL };

  beforeEach(async () => {
    h = build();
    await h.orgs.create(org(ORG_A, 'acme', 'Acme Inc'));
  });

  it('mints an ORG token carrying the stored role and token version', async () => {
    await h.memberships.create(membership(ORG_A, { role: 'admin', tokenVersion: 7 }));

    const res = await h.service.switchOrg(caller, ORG_A);
    expect(res).toMatchObject({ tokenType: 'Bearer', orgId: ORG_A, role: 'admin' });

    const payload = h.jwt.verify<JwtPayload>(res.accessToken);
    expect(payload).toMatchObject({ typ: 'org', sub: USER_ID, org: ORG_A, role: 'admin', tv: 7 });
  });

  it('refuses an org the caller has no membership of', async () => {
    await expect(h.service.switchOrg(caller, ORG_B)).rejects.toThrow(ForbiddenException);
  });

  it('refuses a deactivated membership with the same message as a missing one', async () => {
    await h.memberships.create(membership(ORG_A, { status: 'deactivated' }));
    // Identical wording on purpose — otherwise this endpoint tells anyone with
    // a token which orgs a given account belongs to.
    await expect(h.service.switchOrg(caller, ORG_A)).rejects.toThrow(
      'You do not have access to that organization.',
    );
  });

  it('refuses an unredeemed invitation, and says so', async () => {
    await h.memberships.create(membership(ORG_A, { status: 'invited' }));
    await expect(h.service.switchOrg(caller, ORG_A)).rejects.toThrow(/has not been accepted yet/);
  });
});

describe('TokenService', () => {
  it('mints identity and org tokens that differ only where they must', async () => {
    const jwt = new JwtService({ secret: SECRET, signOptions: { expiresIn: '1h' } });
    const tokens = new TokenService(jwt);

    const idn = jwt.verify<JwtPayload>(await tokens.issueIdentityToken({ id: 'u', email: 'e' }));
    const org = jwt.verify<JwtPayload>(
      await tokens.issueOrgToken({ id: 'u', email: 'e' }, membership(ORG_A, { role: 'owner' })),
    );

    expect(idn).toMatchObject({ typ: 'idn', sub: 'u', email: 'e' });
    expect(org).toMatchObject({ typ: 'org', sub: 'u', org: ORG_A, role: 'owner', tv: 1 });
  });
});

describe('AuthService — imported memberships activate on sign-in', () => {
  let h: Harness;

  beforeEach(async () => {
    h = build();
    await h.orgs.create(org(ORG_A, 'acme', 'Acme'));
    await h.orgs.create(org(ORG_B, 'globex', 'Globex'));
  });

  it('flips an invited (roster-imported) membership to active and lists it', async () => {
    await h.memberships.create(membership(ORG_A, { status: 'invited', role: 'admin' }));

    await h.service.signup(EMAIL);
    const result = await h.service.verifyOtp(EMAIL, h.sentOtp()!);

    expect(result.memberships).toEqual([expect.objectContaining({ orgId: ORG_A, role: 'admin' })]);
    const stored = await h.memberships.findByOrgAndUser(ORG_A, USER_ID);
    expect(stored?.status).toBe('active');
  });

  it('sign-in then switch-org works end to end for an imported admin', async () => {
    await h.memberships.create(membership(ORG_A, { status: 'invited', role: 'admin' }));

    await h.service.signup(EMAIL);
    await h.service.verifyOtp(EMAIL, h.sentOtp()!);
    const switched = await h.service.switchOrg({ id: USER_ID, email: EMAIL }, ORG_A);

    expect(switched.orgId).toBe(ORG_A);
    expect(switched.role).toBe('admin');
  });

  it('never resurrects a deactivated membership', async () => {
    await h.memberships.create(membership(ORG_A, { status: 'invited' }));
    await h.memberships.create(membership(ORG_B, { status: 'deactivated' }));

    await h.service.signup(EMAIL);
    const result = await h.service.verifyOtp(EMAIL, h.sentOtp()!);

    expect(result.memberships.map((m) => m.orgId)).toEqual([ORG_A]);
    const gone = await h.memberships.findByOrgAndUser(ORG_B, USER_ID);
    expect(gone?.status).toBe('deactivated');
  });
});
