import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';

/**
 * A live check-in call, from the server's point of view: who it belongs to and
 * which tenant they were acting in when it started.
 */
export interface ToolSession {
  /** Opaque reference handed to the agent in its instructions. */
  ref: string;
  memberId: string;
  /** The tenant the call was minted in — the scope every tool write runs under. */
  orgId: string;
  /** Denormalised from the membership so the webhook needs no extra read. */
  email: string;
  agentId: string;
  createdAt: number;
  expiresAt: number;
}

/**
 * How long a minted session stays usable. A daily check-in runs a handful of
 * minutes; 30 is generous headroom for a member who wanders off mid-call, and
 * short enough that a leaked ref is worthless by the time anyone finds it.
 */
// A call must never outlive its ability to save. `save_checkin` fires at the
// END of the check-in, so a session that expires mid-call fails at exactly the
// moment the member is being told their check-in is saved — and the agent, told
// only that an identifier is missing, asks the human for one. Sized well beyond
// any real check-in rather than tuned to the average, because the cost of being
// too short is a lost check-in and a confusing question, and the cost of being
// too long is a resolvable ref sitting in memory.
export const TOOL_SESSION_TTL_MS = 4 * 60 * 60_000;

/**
 * Bound on the map. Sessions are swept by expiry on every access, so this only
 * matters if minting massively outpaces expiry — in which case dropping the
 * oldest is better than growing without limit.
 */
const MAX_SESSIONS = 5000;

/**
 * The correlation the tool webhooks don't get for free.
 *
 * Napster's explicit-flow tools POST to us over plain HTTP with no session
 * identifier of their own — the only thing tying a webhook call to a member is
 * the `memberId` the MODEL puts in the arguments, which is to say: a string a
 * language model was asked nicely to copy. That is not an authentication
 * factor. Anything holding the shared tool key could read or write any member's
 * check-ins by naming them, and a confused model could do it by accident.
 *
 * So the server mints a session when it creates the call (see
 * NapsterProvisioningService.createCallSession, which runs under the member's
 * own device signature and therefore genuinely knows who they are), and the
 * webhook resolves its subject from that session instead of from the payload. A
 * `memberId` in the arguments is then only ever CHECKED, never trusted:
 * disagree with the session and the call is refused.
 *
 * ── Storage ───────────────────────────────────────────────────────────────
 * In-memory, deliberately. These live for minutes, are worthless after the
 * call, and must not outlive a restart (a session that survives a deploy is a
 * session nobody can audit). The cost is that it assumes a single instance —
 * the same assumption the throttler's in-memory storage and the KB sync's
 * debounce timers already make app-wide. Horizontal scaling has to solve all
 * three together (shared Redis-backed storage), not this one alone.
 */
@Injectable()
export class ToolSessionStore {
  private readonly logger = new Logger(ToolSessionStore.name);
  private readonly byRef = new Map<string, ToolSession>();

  /** Mint a session for a call that is about to start. */
  create(input: { memberId: string; orgId: string; email: string; agentId: string }): ToolSession {
    this.sweep();
    if (this.byRef.size >= MAX_SESSIONS) {
      // Insertion order = age order, so the first key is the oldest.
      const oldest = this.byRef.keys().next().value;
      if (oldest) this.byRef.delete(oldest);
    }
    const now = Date.now();
    const session: ToolSession = {
      // 128 bits, so the ref is unguessable on its own — the tool key gets you
      // to the door, the ref decides whose room you are in.
      ref: randomBytes(16).toString('hex'),
      memberId: input.memberId,
      orgId: input.orgId,
      email: input.email,
      agentId: input.agentId,
      createdAt: now,
      expiresAt: now + TOOL_SESSION_TTL_MS,
    };
    this.byRef.set(session.ref, session);
    return session;
  }

  /** The session for a ref, or null when it is unknown or expired. */
  findByRef(ref: string): ToolSession | null {
    const session = this.byRef.get(ref);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.byRef.delete(ref);
      return null;
    }
    return session;
  }

  /**
   * The member's most recent open session.
   *
   * The fallback for agents whose tool definition predates the `sessionRef`
   * parameter (see tools/create-napster-functions.ts): we can still refuse a
   * `memberId` that has no call in progress, which turns "any member, any time"
   * into "a member who is on a call right now". Weaker than a ref — two members
   * on calls simultaneously are indistinguishable if the model names the wrong
   * one — but strictly better than trusting the argument outright.
   */
  findOpenForMember(memberId: string): ToolSession | null {
    this.sweep();
    let best: ToolSession | null = null;
    for (const session of this.byRef.values()) {
      if (session.memberId !== memberId) continue;
      if (!best || session.createdAt > best.createdAt) best = session;
    }
    return best;
  }

  /** Explicitly end a session — nothing calls this yet; TTL is the normal path. */
  revoke(ref: string): void {
    this.byRef.delete(ref);
  }

  private sweep(): void {
    const now = Date.now();
    let dropped = 0;
    for (const [ref, session] of this.byRef) {
      if (session.expiresAt <= now) {
        this.byRef.delete(ref);
        dropped++;
      }
    }
    if (dropped > 0) this.logger.debug(`Swept ${dropped} expired tool session(s)`);
  }
}
