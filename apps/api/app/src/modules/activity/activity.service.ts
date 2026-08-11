import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { AccountsStore } from '../gmail/accounts.store.js';
import { JiraAccountsStore } from '../jira/jira-accounts.store.js';
import { JiraApiService } from '../jira/jira-api.service.js';
import { TasksService } from '../tasks/tasks.service.js';
import { currentOrgContextOrNull } from '../../common/context/org-context.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';

export interface MemberActivityToday {
  userId: string;
  /** Distinct tasks this user touched today (created/status/edit/… events by them). */
  tasks: number;
  /** Jira issues assigned to them updated since start of day (their own OAuth token). */
  jira: number;
  /** Commits today — 0 until the Bitbucket integration lands (honest zero, not fake). */
  commits: number;
}

/** How long a computed board stays fresh — Jira fan-out is the expensive part. */
const CACHE_TTL_MS = 5 * 60_000;
/** Cap counted issues per user per day — enough for a bar chart. */
const JIRA_COUNT_CAP = 50;

/**
 * "Today's work" per member — the manager dashboard's activity bars. Counts
 * come from real stores only:
 *
 * - tasks   → our task history (who touched what today)
 * - jira    → each member's OWN connected Jira account (per-user OAuth), JQL
 *             `assignee = currentUser() AND updated >= startOfDay()`
 * - commits → 0 until Bitbucket ingestion exists
 *
 * Visible to admins and team managers (same audience as the dashboard). The
 * Jira fan-out (one search per connected member) is cached for 5 minutes.
 */
@Injectable()
export class ActivityService {
  private readonly logger = new Logger(ActivityService.name);
  /**
   * Keyed by orgId, because the service instance is process-global while the
   * rows are tenant data: an unkeyed cache warmed by org A would replay org
   * A's activity to org B for five minutes — the repositories' org scoping
   * can't help once the result is memoized above them.
   */
  private readonly cache = new Map<string, { at: number; rows: MemberActivityToday[] }>();

  constructor(
    private readonly users: UsersService,
    private readonly teams: TeamsService,
    private readonly tasks: TasksService,
    private readonly jiraAccounts: JiraAccountsStore,
    private readonly jiraApi: JiraApiService,
    // Unused today, but the Gmail counterpart ("emails triaged") slots in here.
    private readonly gmailAccounts: AccountsStore,
  ) {}

  async today(actorId: string): Promise<MemberActivityToday[]> {
    // Staff = the PER-ORG role (owner/admin in the current org), never the
    // legacy global User.role — the same person can be staff here and a plain
    // member in their other org.
    const allowed = callerIsOrgStaff() || (await this.teams.isManagerAnywhere(actorId));
    if (!allowed) {
      throw new ForbiddenException('Only an admin or a team manager can view this');
    }

    const orgId = currentOrgContextOrNull()?.orgId ?? '';
    const hit = this.cache.get(orgId);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.rows;

    const roster = await this.users.listAssignable();
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const todayIso = startOfDay.toISOString();

    // ── tasks touched today, from task history (one scan, all members) ──────
    const touched = new Map<string, Set<string>>(); // userId → task ids
    const allTasks = await this.tasks.listForActor(actorId, {});
    for (const task of allTasks) {
      for (const event of task.history) {
        if (event.at >= todayIso) {
          let set = touched.get(event.by);
          if (!set) touched.set(event.by, (set = new Set()));
          set.add(task.id);
        }
      }
    }

    // ── Jira updates today, per member with a connected account ─────────────
    const jiraCounts = new Map<string, number>();
    const jiraUserIds = new Set(await this.jiraAccounts.listAllUserIds());
    await Promise.all(
      roster
        .filter((u) => jiraUserIds.has(u.id))
        .map(async (u) => {
          try {
            const [account] = await this.jiraAccounts.findByUser(u.id);
            const cloudId = account?.resources[0]?.id; // JiraResource.id IS the cloudId
            if (!account || !cloudId) return;
            const result = await this.jiraApi.search(
              account.accountId,
              cloudId,
              'assignee = currentUser() AND updated >= startOfDay() ORDER BY updated DESC',
              { maxResults: JIRA_COUNT_CAP },
            );
            jiraCounts.set(u.id, result.issues.length);
          } catch (err) {
            // Token expired / site unreachable — an honest 0 beats a 500 board.
            this.logger.debug(
              `Jira activity for ${u.email} unavailable: ${err instanceof Error ? err.message : 'unknown'}`,
            );
          }
        }),
    );

    const rows = roster.map((u) => ({
      userId: u.id,
      tasks: touched.get(u.id)?.size ?? 0,
      jira: jiraCounts.get(u.id) ?? 0,
      commits: 0,
    }));
    this.cache.set(orgId, { at: Date.now(), rows });
    return rows;
  }
}
