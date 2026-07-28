/**
 * One definition of "a seat is taken", because there are four doors into an org
 * and they used to disagree about what counted.
 *
 * The old rule was `countActiveForOrg` — active memberships only. That misses
 * every seat an org has already promised but not yet filled:
 *
 *  - a **roster row** (`POST /users/invite`, or a CSV import) writes an
 *    `invited` membership. Nobody counted it, so a 100-row file added 100
 *    future seats for free and the org only discovered the overshoot months
 *    later, one failed sign-in at a time.
 *  - an **outstanding invitation** is a seat that becomes real the moment
 *    somebody clicks a link.
 *
 * Both are held seats. Counting only the ones already sitting down is how an
 * org ends up over its own limit while every screen still reports it as under.
 *
 * The dedupe matters: a person can be on the roster *and* hold a live
 * invitation (roster first, emailed later). That is one human and one seat, so
 * a pending invite is only counted when no membership already covers the
 * address. Deactivated memberships are free — that is what deactivating is for.
 */
import type { Invite, MemberStatus } from './orgs.types.js';

export interface SeatUsage {
  /** Signed in and working. */
  active: number;
  /** On the roster, not yet signed in. Assignable, and holding a seat. */
  invited: number;
  /** Live invitation links with nobody on the roster behind them yet. */
  pending: number;
  /** What the limit is measured against. */
  used: number;
  limit: number;
  /** Never negative — an org already over its limit has 0 free, not -6. */
  free: number;
}

export function seatUsage(
  memberships: readonly { email: string; status: MemberStatus }[],
  pendingInvites: readonly Pick<Invite, 'email'>[],
  limit: number,
): SeatUsage {
  const held = new Set<string>();
  let active = 0;
  let invited = 0;
  for (const m of memberships) {
    if (m.status === 'deactivated') continue;
    held.add(m.email.trim().toLowerCase());
    if (m.status === 'active') active++;
    else invited++;
  }
  const pending = pendingInvites.filter((i) => !held.has(i.email.trim().toLowerCase())).length;
  const used = active + invited + pending;
  return { active, invited, pending, used, limit, free: Math.max(0, limit - used) };
}

/**
 * The one sentence every door says when it runs out of seats.
 *
 * It names the org, shows the arithmetic, and — unlike the message it replaces
 * — does not tell an admin to "upgrade the plan", because there is no
 * self-serve plan to upgrade. Seat limits are raised by an operator, so the
 * copy asks for the thing that actually works.
 */
export function seatLimitMessage(orgName: string, usage: SeatUsage, wanted: number): string {
  const parts = [`${usage.active} active`];
  if (usage.invited) parts.push(`${usage.invited} on the roster`);
  if (usage.pending) parts.push(`${usage.pending} invitation(s) outstanding`);
  return (
    `${orgName} has ${usage.limit} seat(s): ${parts.join(', ')}. ` +
    `Adding ${wanted} more would need ${usage.used + wanted}. ` +
    `Deactivate someone, revoke a pending invitation, or ask an operator to raise the seat limit.`
  );
}
