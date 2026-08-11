import { describe, expect, it } from '@jest/globals';
import { UserThrottlerGuard } from './user-throttler.guard.js';

/** getTracker is protected; the test drives it the way Nest does. */
const track = (req: Record<string, unknown>): Promise<string> =>
  (
    Object.getPrototypeOf(UserThrottlerGuard.prototype) &&
    (UserThrottlerGuard.prototype as unknown as {
      getTracker(r: Record<string, unknown>): Promise<string>;
    })
  ).getTracker.call({}, req);

describe('UserThrottlerGuard — a shared office IP must not be one bucket', () => {
  it('buckets two signed-in people on one IP separately', async () => {
    // The whole point: 38 people behind one NAT used to share a 120/min
    // budget, so the team locked itself out simply by growing.
    const a = await track({ ip: '203.0.113.7', user: { id: 'alice' } });
    const b = await track({ ip: '203.0.113.7', user: { id: 'bob' } });
    expect(a).not.toEqual(b);
    expect(a).toBe('user:alice');
  });

  it('follows the person across networks rather than the address', async () => {
    const office = await track({ ip: '203.0.113.7', user: { id: 'alice' } });
    const home = await track({ ip: '198.51.100.2', user: { id: 'alice' } });
    expect(office).toEqual(home);
  });

  it('keeps the IP bucket when nobody is signed in yet', async () => {
    // Sign-in and OTP send have no identity to key on, and anonymous abuse is
    // exactly what an IP limit is for.
    expect(await track({ ip: '198.51.100.2' })).toBe('ip:198.51.100.2');
  });

  it('never collides an ip key with a user key', async () => {
    const spoofed = await track({ ip: 'user:alice' });
    expect(spoofed).toBe('ip:user:alice');
    expect(spoofed).not.toBe('user:alice');
  });
});
