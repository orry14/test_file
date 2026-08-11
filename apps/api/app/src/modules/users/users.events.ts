/**
 * Domain events UsersService emits on the app-wide event bus. Users knows
 * nothing about who listens — ropeteam subscribes to keep its member
 * snapshot's denormalized name copy in step with renames from any door.
 */
export const USER_EVENTS = {
  /** A user's display name changed (web PATCH /me or the device profile sync). */
  RENAMED: 'user.renamed',
} as const;

export interface UserRenamedEvent {
  userId: string;
  name: string;
}
