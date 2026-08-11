import { seatLimitMessage, seatUsage } from './seats.js';
import type { MemberStatus } from './orgs.types.js';

const m = (email: string, status: MemberStatus) => ({ email, status });
const inv = (email: string) => ({ email });

describe('seatUsage', () => {
  it('counts an active member', () => {
    expect(seatUsage([m('a@x.com', 'active')], [], 10).used).toBe(1);
  });

  it('counts a roster row that has never signed in', () => {
    // The whole reason this function exists: `invited` memberships were
    // invisible to the old count, so a CSV import added uncounted seats that
    // only became real months later, one sign-in at a time.
    const u = seatUsage([m('a@x.com', 'invited')], [], 10);
    expect(u).toMatchObject({ active: 0, invited: 1, used: 1 });
  });

  it('counts an outstanding invitation', () => {
    expect(seatUsage([], [inv('a@x.com')], 10)).toMatchObject({ pending: 1, used: 1 });
  });

  it('frees the seat of a deactivated member', () => {
    expect(seatUsage([m('a@x.com', 'deactivated')], [], 10).used).toBe(0);
  });

  it('charges one seat when a roster row and an invitation are the same person', () => {
    // Roster first, emailed later — one human, one seat. Double-counting here
    // would lock an org out of its own remaining seats.
    expect(seatUsage([m('a@x.com', 'invited')], [inv('a@x.com')], 10).used).toBe(1);
  });

  it('matches on the address regardless of case or padding', () => {
    expect(seatUsage([m(' A@X.com ', 'invited')], [inv('a@x.com')], 10).used).toBe(1);
  });

  it('reports no free seats — never negative — when an org is over its limit', () => {
    const u = seatUsage([m('a@x.com', 'active'), m('b@x.com', 'active')], [], 1);
    expect(u).toMatchObject({ used: 2, limit: 1, free: 0 });
  });
});

describe('seatLimitMessage', () => {
  it('shows the arithmetic that refused the request', () => {
    const msg = seatLimitMessage('Napster', seatUsage([m('a@x.com', 'active')], [], 1), 3);
    expect(msg).toContain('Napster has 1 seat(s)');
    expect(msg).toContain('Adding 3 more would need 4');
  });

  it('names only the categories that are actually holding seats', () => {
    const msg = seatLimitMessage('Napster', seatUsage([m('a@x.com', 'active')], [], 1), 1);
    expect(msg).toContain('1 active');
    expect(msg).not.toContain('on the roster');
    expect(msg).not.toContain('outstanding');
  });

  it('does not promise a self-serve upgrade, because there is not one', () => {
    const msg = seatLimitMessage('Napster', seatUsage([], [], 0), 1);
    expect(msg).not.toMatch(/upgrade the plan/i);
    expect(msg).toContain('ask an operator to raise the seat limit');
  });
});
