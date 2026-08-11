/**
 * Shared vocabulary for the Roles surface — the roster with platform roles,
 * peer visibility and removal, plus the reporting-line panels. Both apps map
 * their reads onto these shapes and inject the mutation door (the web wraps
 * HTTP, the desktop wraps window.tokenAPI).
 */

/** One roster person as the Roles page needs them. */
export interface RolesPageMember {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string | null;
  /** Platform admin — drives the badge and the dropdown's current value. */
  admin?: boolean;
  /** Role can't be changed and the person can't be removed (the desktop's owner). */
  roleLocked?: boolean;
  /** Static label when no dropdown renders; defaults to Admin/Member. */
  roleLabel?: string;
  /** On the roster by email but hasn't signed in yet. */
  invited?: boolean;
  /** Their work is hidden from teammates; manager and admins still see it. */
  hiddenFromPeers?: boolean;
  /** Team names — widens the search haystack when the source knows them. */
  teams?: string[];
}

export type RolesTeamRole = 'manager' | 'member';

/** The team selected in the app's switcher — per-team role badges and the
 *  membership filter hang off it. */
export interface RolesTeamScope {
  id: string;
  name: string;
  members: { userId: string; role: RolesTeamRole }[];
}

/** One person in the org tree — the reporting-line panels' unit. */
export interface RolesOrgNode {
  id: string;
  name: string;
  avatarUrl?: string | null;
  /** Who they report to; null/undefined means unplaced. */
  parentId?: string | null;
  /** Team names for the unassigned rows' second line. */
  teams?: string[];
}

/**
 * Every write the page performs — injected per app. Methods throw with a
 * human message on refusal; the page surfaces it beside the control that
 * asked. Each method is expected to refresh the app's roster read on success
 * (the page never patches state locally — a rejected write must not leave
 * the UI showing something that was never stored).
 */
export interface RolesDataSource {
  setPlatformRole(userId: string, role: 'admin' | 'member'): Promise<unknown>;
  setPeerVisibility(userId: string, hidden: boolean): Promise<unknown>;
  removeFromRoster(userId: string): Promise<unknown>;
  setManager(userId: string, managerId: string | null): Promise<unknown>;
}
