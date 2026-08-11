/**
 * Shared vocabulary for the Teams roster surface — the shapes both apps map
 * their teams/roster reads onto, and the mutation door each app injects
 * (the web wraps its HTTP thunks, the desktop wraps window.tokenAPI ops).
 */

export type TeamsRole = 'manager' | 'member';

/** One roster person as the Teams page needs them — adapters resolve status
 *  colour and the invited flag from their own read models. */
export interface TeamsPageMember {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string | null;
  /** Job title / org role — only used to widen the picker search. */
  role?: string;
  /** Assigned by email but hasn't signed in yet — feeds the amber stat. */
  invited?: boolean;
  /** Avatar ring on member rows (the web tints by check-in status). */
  statusColor?: string;
}

export interface TeamsPageTeam {
  id: string;
  name: string;
  description?: string;
  /** Accent for the monogram tile; hashed from the id when unset. */
  color?: string | null;
  memberIds: string[];
  /** Per-team roles — a member is 'member' unless marked 'manager' here. */
  members?: { userId: string; role: string }[];
  /** The viewer's role on this team, when the source knows it. */
  myRole?: string;
  /** "Created by … · ago" line — rendered only when both are present. */
  createdBy?: string;
  createdAt?: string;
}

/** An outstanding org invitation carrying a team — a pending row until accepted. */
export interface TeamsPendingInvite {
  id: string;
  email: string;
  teamId?: string;
  createdAt: string;
  expiresAt?: string;
}

export interface InviteBatchResult {
  invited: { email: string }[];
  skipped: { email: string; reason: string }[];
  failed: { email: string; reason: string }[];
}

export interface TeamInviteResult {
  /** 'added' and 'invited' toast as wins; anything else reads out its reason. */
  status: 'added' | 'invited' | (string & {});
  reason?: string;
}

/**
 * Every write the page performs — injected per app. Methods throw with a
 * human message on refusal; the page surfaces it in the error banner.
 * The two invite methods are optional capabilities: when absent the
 * invite-by-email rows simply don't render (the desktop has no twin).
 */
export interface TeamsDataSource {
  /** Returns the created team's id so the page can select it. */
  createTeam(name: string, description: string, memberIds: string[]): Promise<{ id: string }>;
  renameTeam(teamId: string, name: string, description: string): Promise<unknown>;
  deleteTeam(teamId: string): Promise<unknown>;
  assignMembers(teamId: string, memberIds: string[]): Promise<unknown>;
  unassignMember(teamId: string, memberId: string): Promise<unknown>;
  setMemberRole(teamId: string, userId: string, role: TeamsRole): Promise<unknown>;
  /** Org invitation from the create-team modal (no team exists yet to carry). */
  inviteMember?(email: string): Promise<InviteBatchResult>;
  /** Invite straight onto a team — active members land instantly. */
  inviteToTeam?(teamId: string, email: string): Promise<TeamInviteResult>;
}

export type TeamsNotify = (kind: 'success' | 'info' | 'error', text: string) => void;

/** Human "3h ago" from an ISO timestamp — the team card's created line. */
export const teamsTimeAgo = (iso: string): string => {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
};
