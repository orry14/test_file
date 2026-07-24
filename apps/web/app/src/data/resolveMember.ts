// Bridges the real logged-in account (AuthUser, from the backend) to the
// TeamMember view shape the dashboards are keyed against. Activity fields are
// honest empty states — the ingest layer (Jira/Bitbucket/check-ins, or a
// manual Integrations "Extract now" pass — see activitySource) fills them in
// as it lands.
import type { AuthUser, TeamMember } from '@appTypes/models';

/** The real account as a dashboard-renderable TeamMember — no persona stand-in. */
export const resolveTeamMember = (user: AuthUser): TeamMember => ({
  id: user.id,
  name: user.name,
  email: user.email,
  avatarUrl: user.avatarUrl,
  role: user.role === 'admin' ? 'Admin' : 'Member',
  team: '',
  status: 'idle',
  currentTask: 'No activity ingested yet',
  source: 'Check-in',
  lastCheckIn: new Date().toISOString(),
  openActionItems: 0,
});
