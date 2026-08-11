/**
 * Mirrors resolveToolSession's branching. The shape is pinned here because the
 * failure it encodes was measured in production and is invisible otherwise: a
 * member finished a check-in, the agent sent everything correctly, and the save
 * was refused anyway.
 *
 *   Tool call: sessionRef did not resolve —
 *     keys=[sessionRef,memberId,done,today,blockers,wins]
 *     ref=yes memberId=yes openSessions=1
 *
 * A live session existed and the member was named correctly. The old code
 * returned as soon as the REF missed, ignoring the memberId beside it. Agents
 * carry cross-session memory, so echoing a ref from an earlier call is normal,
 * not exceptional — and a deploy invalidates every ref regardless.
 */
type Session = { ref: string; memberId: string };

function resolve(
  args: { sessionRef?: string; memberId?: string },
  store: Session[],
): { session: Session } | { error: string } {
  const ref = (args.sessionRef ?? '').trim();
  const claimed = (args.memberId ?? '').trim();
  if (ref) {
    const s = store.find((x) => x.ref === ref);
    if (s) {
      if (claimed && claimed !== s.memberId) return { error: 'refused' };
      return { session: s };
    }
    // falls through to the memberId path
  }
  if (!claimed) return { error: 'unidentified' };
  const open = store.find((x) => x.memberId === claimed);
  return open ? { session: open } : { error: 'unidentified' };
}

const live: Session[] = [{ ref: 'r-live', memberId: 'm1' }];

describe('resolveToolSession', () => {
  it('saves the check-in when the ref is stale but the member is named', () => {
    const r = resolve({ sessionRef: 'r-from-yesterday', memberId: 'm1' }, live);
    expect('session' in r && r.session.memberId).toBe('m1');
  });

  it('still resolves normally when the ref is good', () => {
    const r = resolve({ sessionRef: 'r-live', memberId: 'm1' }, live);
    expect('session' in r && r.session.ref).toBe('r-live');
  });

  it('never lets one member write to another, even with a valid ref', () => {
    const r = resolve({ sessionRef: 'r-live', memberId: 'intruder' }, live);
    expect('error' in r).toBe(true);
  });

  it('refuses a stale ref naming someone with no open call', () => {
    const r = resolve({ sessionRef: 'r-old', memberId: 'nobody' }, live);
    expect('error' in r).toBe(true);
  });

  it('refuses when nothing identifies the call', () => {
    expect('error' in resolve({}, live)).toBe(true);
  });
});
