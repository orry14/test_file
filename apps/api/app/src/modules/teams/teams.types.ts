/**
 * Per-team role. Platform-wide `admin` (see `UserRole`) is NOT a team role —
 * admins bypass team-role checks everywhere. Within a team:
 *
 * - `manager` — runs the team: can rename it, assign/remove members, and
 *   change member roles. A team can have several managers.
 * - `member`  — belongs to the team; sees the team's data, manages nothing.
 */
export type TeamRole = 'manager' | 'member';

export interface TeamMembership {
  userId: string;
  role: TeamRole;
  /** ISO timestamp when they were added to the team. */
  addedAt: string;
}

export interface Team {
  id: string;
  name: string;
  description?: string;
  /** Optional accent colour (hex) for the team's monogram tile in the UI. */
  color?: string;
  /**
   * The roster with per-team roles, embedded in the team doc. Teams are small
   * (tens of people), so one doc keeps membership reads/writes atomic — no
   * fan-out queries and no partial-assignment states.
   */
  members: TeamMembership[];
  /** User id of the admin who created the team. */
  createdBy: string;
  createdAt: string;
}
