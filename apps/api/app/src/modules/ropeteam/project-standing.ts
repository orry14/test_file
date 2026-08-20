import type { ProjectAccessStatus } from '@ropeteam/contracts';

/**
 * Where one member stands in relation to one project.
 *
 * ── WHY THIS IS A PURE FUNCTION AND NOT A SERVICE ──────────────────────────
 * Two modules need this rule and they cannot share a provider: RopeteamModule
 * already imports ChatModule, so injecting ProjectAccessService into the chat
 * door would close a module cycle. Chat's existing precedent is to import pure
 * helpers from the ropeteam domain (`displayNameFrom`, the event types) and read
 * ropeteam's documents through its own repository — `findChannelProject()` has
 * always read ROPE_PROJECT that way. So each side does its own data read, and
 * the RULE lives here exactly once, where it cannot drift between the doors.
 *
 * ── THE RULE ───────────────────────────────────────────────────────────────
 * `RopeProject.members` is DERIVED: ProjectRegistry.setMemberActivity() adds
 * anyone whose synced sessions name the project. It records TOUCH, not
 * permission. `invite()` refuses anyone already on the roster, so a grant row
 * can only have been written for someone who was NOT a member at the time — if
 * they are on the roster now, that entry is a CONSEQUENCE of the grant and
 * cannot be independent evidence for it.
 *
 * Hence: once a grant row exists it decides, and `active` is the only status
 * that opens anything.
 */
export type ProjectStanding =
  /** On the derived roster with no grant behind it — the project is theirs. */
  | 'native'
  /** An active Collab grant. Opens `docs` and nothing else. */
  | 'collaborator'
  /** A grant row that is not active: pending, revoked or declined. */
  | 'withdrawn'
  /** No roster entry and no grant. */
  | 'none';

/**
 * A grant row that exists but no longer opens anything — pending, revoked or
 * declined. Roster-independent by design: this is the fact that OVERRIDES a
 * roster entry, so it cannot be conditioned on one.
 */
export function grantWithdrawn(grant: ProjectAccessStatus | null): boolean {
  return grant !== null && grant !== 'active';
}

/**
 * An admin explicitly took this project's access away — the one status that is
 * a DENIAL rather than merely the absence of a grant.
 *
 * ── WHY THIS IS NARROWER THAN `grantWithdrawn` ─────────────────────────────
 * `grantWithdrawn` is true for `pending` and `declined` too, and those must not
 * deny anything: an outstanding invitation, or one the invitee turned down, is
 * not a statement that the person may no longer see the project. Someone who
 * already had access through their team and is then invited would otherwise
 * LOSE it the moment the invitation was written, which is the opposite of what
 * inviting them meant.
 *
 * `revoked` is different in kind. It is the only status a human produces by
 * choosing to end someone's access, so it is the only one that may override the
 * other ways in which a project can become visible. See `assertReadable` in
 * doc.service.ts, where it is applied.
 */
export function grantRevoked(grant: ProjectAccessStatus | null): boolean {
  return grant === 'revoked';
}

export function projectStanding(
  onRoster: boolean,
  grant: ProjectAccessStatus | null,
): ProjectStanding {
  if (grant === 'active') return 'collaborator';
  if (grantWithdrawn(grant)) return 'withdrawn';
  return onRoster ? 'native' : 'none';
}

/**
 * Belongs to the project in their own right.
 *
 * Deliberately narrower than "may read the project's docs": an ACTIVE
 * collaborator is not native. Doors that must exclude collaborators — the
 * project chat room, and the audience the work agent may name into it — ask
 * this. Doors that intend to admit collaborators name `'collaborator'`
 * explicitly, so the difference between them is written down rather than
 * accidental.
 */
export function isNativeProjectMember(
  onRoster: boolean,
  grant: ProjectAccessStatus | null,
): boolean {
  return projectStanding(onRoster, grant) === 'native';
}
