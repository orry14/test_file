import { describe, expect, it } from '@jest/globals';
import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ChatStreamGuard, STREAM_TOKEN_TYPE } from './chat-stream.guard.js';

const jwt = new JwtService({ secret: 'test-secret', signOptions: { expiresIn: '5m' } });
const guard = new ChatStreamGuard(jwt);

const ctxWith = (auth?: string): never =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ headers: auth ? { authorization: auth } : {} }) }),
  }) as never;

const open = (token: string) => guard.canActivate(ctxWith(`Bearer ${token}`));

describe('ChatStreamGuard — the stream has two kinds of caller', () => {
  it('admits the web app with its org JWT', async () => {
    const token = await jwt.signAsync({ typ: 'org', sub: 'u-1', org: 'org-a', role: 'member' });
    await expect(open(token)).resolves.toBe(true);
  });

  it('admits the desktop with a stream ticket', async () => {
    // The desktop signs request BODIES with its device key, which a long-lived
    // GET does not have — so it trades one signed POST for this.
    const token = await jwt.signAsync({ typ: STREAM_TOKEN_TYPE, sub: 'm-1', org: 'org-a' });
    await expect(open(token)).resolves.toBe(true);
  });

  it('refuses an identity token — it names no tenant', async () => {
    // An idn token deliberately carries no org, and fan-out gates on org. A
    // subscriber without one matches nothing, or worse, is treated as matching.
    const token = await jwt.signAsync({ typ: 'idn', sub: 'u-1', email: 'a@b.com' });
    await expect(open(token)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses a token type it does not know', async () => {
    const token = await jwt.signAsync({ typ: 'something-else', sub: 'u-1', org: 'org-a' });
    await expect(open(token)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses a forged or tampered token', async () => {
    const other = new JwtService({ secret: 'not-our-secret' });
    const token = await other.signAsync({ typ: STREAM_TOKEN_TYPE, sub: 'm-1', org: 'org-a' });
    await expect(open(token)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses an expired ticket', async () => {
    const token = await jwt.signAsync(
      { typ: STREAM_TOKEN_TYPE, sub: 'm-1', org: 'org-a' },
      { expiresIn: '-1s' },
    );
    await expect(open(token)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses a request with no credential at all', async () => {
    await expect(guard.canActivate(ctxWith())).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('takes identity from the token, never from the request', async () => {
    const token = await jwt.signAsync({ typ: 'org', sub: 'u-1', org: 'org-a', role: 'admin' });
    const req: Record<string, unknown> = { headers: { authorization: `Bearer ${token}` } };
    await guard.canActivate({
      switchToHttp: () => ({ getRequest: () => req }),
    } as never);
    expect(req.user).toEqual({ id: 'u-1', orgId: 'org-a', role: 'admin' });
  });
});
