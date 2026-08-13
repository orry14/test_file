import { Injectable, Logger } from '@nestjs/common';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { StoryLlmClient } from './story-llm.client.js';
import { StoryService } from './story.service.js';
import { resolveReportWindow } from './report-window.js';
import { runInOrg, runUnscoped } from '../../common/context/org-context.js';

/**
 * Progress stories before anyone asks for them — the story twin of
 * report-sweep.service.ts.
 *
 * A story is generated on the MEMBER'S OWN machine and pushed; the server
 * fallback (key set) otherwise only fired when a manager READ a stale one and
 * watched the page generate it. A member whose app is closed therefore had no
 * fresh story until someone went looking. This sweep fills the one window a
 * manager opens onto an arc — This Week — for members who worked recently but
 * whose device demonstrably isn't producing it, through the exact path a read
 * miss takes. Members' own devices still win the common case for free.
 */

/** Twice an hour — the backup's backup; devices carry the real load. */
const TICK_MS = 30 * 60_000;
/** Only members who worked recently — everyone else's story is settled. */
const RECENT_ACTIVITY_MS = 26 * 60 * 60_000;
/**
 * ...and not TOO recently: the member's own device generates minutes after they
 * go idle, on their subscription, for free. Holding back this long is what makes
 * the server a backup instead of a competitor paying for work a laptop was about
 * to do.
 */
const DEVICE_GRACE_MS = 15 * 60_000;
/** A story younger than this is left alone even if its member kept working. */
const MIN_STORY_AGE_MS = 30 * 60_000;
/** The arc a manager actually opens; the device loop covers the rest. */
const SWEEP_LABEL = 'This Week';

@Injectable()
export class StorySweepService {
  private readonly logger = new Logger(StorySweepService.name);
  private timer: NodeJS.Timeout | null = null;
  /** One sweep at a time — a slow model run must not stack ticks. */
  private sweeping = false;

  constructor(
    private readonly orgs: OrgsRepository,
    private readonly repo: RopeteamRepository,
    private readonly stories: StoryService,
    private readonly llm: StoryLlmClient,
  ) {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  /**
   * On whenever a server key is configured — the same condition under which a
   * read miss already generates, so this adds no capability, only timing.
   * ROPETEAM_STORY_SWEEP=false turns it off without removing the key.
   */
  isEnabled(): boolean {
    return this.llm.isConfigured() && (process.env.ROPETEAM_STORY_SWEEP ?? '').trim() !== 'false';
  }

  async tick(): Promise<{ generated: number; skipped: number }> {
    if (!this.isEnabled() || this.sweeping) return { generated: 0, skipped: 0 };
    this.sweeping = true;
    let generated = 0;
    let skipped = 0;
    try {
      const orgs = await runUnscoped('story sweep: enumerate orgs to sweep', () =>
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
            `Story sweep failed for org ${org.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } finally {
      this.sweeping = false;
    }
    if (generated > 0) this.logger.log(`Story sweep: ${generated} generated, ${skipped} fresh`);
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
      // Too long idle: settled. Too recently active: the device gets first claim.
      if (idleFor > RECENT_ACTIVITY_MS || idleFor < DEVICE_GRACE_MS) continue;
      // The member's own clock — the same zone the desktop story loop keys This
      // Week to, so the sweep fills the exact slot a read resolves against.
      const { from } = resolveReportWindow({ label: SWEEP_LABEL }, snap.timezone || timezone);
      const cached = await this.repo.getStory(snap.id, from);
      if (cached) {
        const made = Date.parse(cached.createdAt);
        // Fresh enough, or nothing happened since — not worth a model run.
        if (!Number.isNaN(made) && (now - made < MIN_STORY_AGE_MS || last <= made)) {
          skipped += 1;
          continue;
        }
      }
      // Sequential on purpose: a story takes the model seconds, and the roster
      // arriving at once is how bills and rate limits happen.
      if (await this.stories.refreshStoryForSweep(snap.id, { from, label: SWEEP_LABEL })) {
        generated += 1;
      }
    }
    return { generated, skipped };
  }
}
