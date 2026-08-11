import { Injectable, Logger } from '@nestjs/common';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { ReportLlmClient } from './report-llm.client.js';
import { ReportService } from './report.service.js';
import { resolveReportWindow } from './report-window.js';
import { runInOrg, runUnscoped } from '../../common/context/org-context.js';

/**
 * Reports before anyone asks for them.
 *
 * Generation is device-first, and the server fallback only fired on a read
 * miss — so "auto" meant "on the member's idle laptop" or "lazily, after a
 * manager already opened the page and watched a spinner give up". A member
 * whose app was closed had no report at all until someone went looking.
 *
 * This sweep walks every org's recently-active members and fills the two
 * windows a manager actually opens, through the exact path a read miss takes
 * (same throttles, same in-flight dedup, same normalization into the org's
 * canonical bucket). Members' own devices still win the common case for free;
 * the sweep is what makes the page open onto a report when they don't.
 */

/**
 * How often to look for members due a refresh. The devices carry the real
 * load now — a Today refresh every ten minutes while the member works, the
 * full sweep when they pause — so the server checking twice an hour is
 * deliberate: it is the backup's backup, and a half-hour detection lag on a
 * broken CLI is a fine price for never racing a laptop to spend money.
 */
const TICK_MS = 30 * 60_000;
/** Only members who worked recently — everyone else's reports are settled. */
const RECENT_ACTIVITY_MS = 26 * 60 * 60_000;
/**
 * ...and not TOO recently. The member's own device generates five minutes
 * after they go idle, on their subscription, for free — the server holding
 * back this long is what makes it a backup instead of a competitor that pays
 * for work a laptop was about to do. A member past this gap with a stale
 * report is a member whose device demonstrably isn't doing it: app closed,
 * CLI missing, push failing.
 */
const DEVICE_GRACE_MS = 15 * 60_000;
/**
 * A report younger than this is left alone even though its member kept
 * working. Same reasoning as the digest's floor: a report does not change
 * meaningfully in half an hour, and this is what stands between a working
 * sweep and an open-ended bill.
 */
const MIN_REPORT_AGE_MS = 30 * 60_000;
/** The windows managers actually open. The device loop covers the rest. */
const SWEEP_WINDOWS = ['Today', 'This Week'] as const;

@Injectable()
export class ReportSweepService {
  private readonly logger = new Logger(ReportSweepService.name);
  private timer: NodeJS.Timeout | null = null;
  /** One sweep at a time — a slow model run must not stack ticks. */
  private sweeping = false;

  constructor(
    private readonly orgs: OrgsRepository,
    private readonly repo: RopeteamRepository,
    private readonly reports: ReportService,
    private readonly llm: ReportLlmClient,
  ) {
    // unref() so the timer never holds the process open — same as the digest mail.
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  /**
   * On whenever a server key is configured — the same condition under which a
   * read miss already generates, so this adds no capability, only timing.
   * ROPETEAM_REPORT_SWEEP=false turns it off without removing the key.
   */
  isEnabled(): boolean {
    return (
      this.llm.isConfigured() && (process.env.ROPETEAM_REPORT_SWEEP ?? '').trim() !== 'false'
    );
  }

  async tick(): Promise<{ generated: number; skipped: number }> {
    if (!this.isEnabled() || this.sweeping) return { generated: 0, skipped: 0 };
    this.sweeping = true;
    let generated = 0;
    let skipped = 0;
    try {
      // Listing orgs is genuinely cross-tenant — it is the loop that then
      // enters each tenant's own scope.
      const orgs = await runUnscoped('report sweep: enumerate orgs to sweep', () =>
        this.orgs.listAll(),
      );
      for (const org of orgs) {
        try {
          const n = await runInOrg({ orgId: org.id, userId: 'system', role: 'owner' }, () =>
            this.sweepOrg(org.timezone),
          );
          generated += n.generated;
          skipped += n.skipped;
        } catch (err) {
          // One org failing must not stop the rest.
          this.logger.warn(
            `Report sweep failed for org ${org.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } finally {
      this.sweeping = false;
    }
    if (generated > 0) this.logger.log(`Report sweep: ${generated} generated, ${skipped} fresh`);
    return { generated, skipped };
  }

  private async sweepOrg(timezone?: string): Promise<{ generated: number; skipped: number }> {
    let generated = 0;
    let skipped = 0;
    const now = Date.now();
    const snapshots = await this.repo.listAllSnapshots();
    for (const snap of snapshots) {
      const last = snap.lastActivity ? Date.parse(snap.lastActivity) : NaN;
      if (Number.isNaN(last)) continue;
      const idleFor = now - last;
      // Too long idle: settled. Too recently active: still working (their
      // device won't generate mid-work either) or just paused — the device
      // gets the first claim on that pause.
      if (idleFor > RECENT_ACTIVITY_MS || idleFor < DEVICE_GRACE_MS) continue;
      for (const label of SWEEP_WINDOWS) {
        // The member's own clock when their device has reported one — the
        // same zone every read resolves against, so the sweep fills the
        // buckets that are actually read.
        const { from } = resolveReportWindow({ label }, snap.timezone || timezone);
        const cached = await this.repo.getReport(snap.id, from, label);
        if (cached) {
          const made = Date.parse(cached.createdAt);
          // Fresh enough, or nothing happened since — not worth a model run.
          if (!Number.isNaN(made) && (now - made < MIN_REPORT_AGE_MS || last <= made)) {
            skipped += 1;
            continue;
          }
        }
        // Sequential on purpose: a report takes the model a minute or two, and
        // the roster arriving at once is how bills and rate limits happen.
        if (await this.reports.refreshReportForSweep(snap.id, { from, label })) {
          generated += 1;
        }
      }
    }
    return { generated, skipped };
  }
}
