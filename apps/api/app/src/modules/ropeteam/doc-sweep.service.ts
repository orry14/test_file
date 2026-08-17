import { Injectable, Logger } from '@nestjs/common';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { DocLlmClient } from './doc-llm.client.js';
import { DocService, DOC_KINDS } from './doc.service.js';
import { runInOrg, runUnscoped } from '../../common/context/org-context.js';

/**
 * Project docs before anyone asks for them — the docs twin of
 * story-sweep.service.ts. Docs are generated on a project member's own machine
 * and pushed; this fills the gap for projects whose members' apps are closed,
 * through the exact path a web Refresh takes. Devices still win the common
 * case for free.
 */

/** Twice an hour — the backup's backup; devices carry the real load. */
const TICK_MS = 30 * 60_000;
/** Only projects worked recently — everything else's docs are settled. */
const RECENT_ACTIVITY_MS = 26 * 60 * 60_000;
/**
 * ...and not TOO recently: a project member's device generates minutes after
 * they go idle, on their subscription, for free. Holding back this long keeps
 * the server a backup instead of a competitor paying for work a laptop was
 * about to do.
 */
const DEVICE_GRACE_MS = 15 * 60_000;

@Injectable()
export class DocSweepService {
  private readonly logger = new Logger(DocSweepService.name);
  private timer: NodeJS.Timeout | null = null;
  /** One sweep at a time — a slow model run must not stack ticks. */
  private sweeping = false;

  constructor(
    private readonly orgs: OrgsRepository,
    private readonly repo: RopeteamRepository,
    private readonly docs: DocService,
    private readonly llm: DocLlmClient,
  ) {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  /** On whenever a server key is configured; ROPETEAM_DOC_SWEEP=false turns it
   *  off without removing the key. */
  isEnabled(): boolean {
    return this.llm.isConfigured() && (process.env.ROPETEAM_DOC_SWEEP ?? '').trim() !== 'false';
  }

  async tick(): Promise<{ generated: number; skipped: number }> {
    if (!this.isEnabled() || this.sweeping) return { generated: 0, skipped: 0 };
    this.sweeping = true;
    let generated = 0;
    let skipped = 0;
    try {
      const orgs = await runUnscoped('doc sweep: enumerate orgs to sweep', () =>
        this.orgs.listAll(),
      );
      for (const org of orgs) {
        try {
          const n = await runInOrg({ orgId: org.id, userId: 'system', role: 'owner' }, () =>
            this.sweepOrg(),
          );
          generated += n.generated;
          skipped += n.skipped;
        } catch (err) {
          // One org failing must not stop the rest.
          this.logger.warn(
            `Doc sweep failed for org ${org.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } finally {
      this.sweeping = false;
    }
    if (generated > 0) this.logger.log(`Doc sweep: ${generated} generated, ${skipped} fresh`);
    return { generated, skipped };
  }

  private async sweepOrg(): Promise<{ generated: number; skipped: number }> {
    let generated = 0;
    let skipped = 0;
    const now = Date.now();
    const projects = await this.repo.listProjects();
    for (const project of projects) {
      const last = Math.max(
        0,
        ...project.members.map((m) => Date.parse(m.lastActiveAt)).filter((t) => !Number.isNaN(t)),
      );
      if (!last) continue;
      const idleFor = now - last;
      // Too long idle: settled. Too recently active: a device gets first claim.
      if (idleFor > RECENT_ACTIVITY_MS || idleFor < DEVICE_GRACE_MS) continue;
      for (const kind of DOC_KINDS) {
        // Staleness and the age cooldown live in prepareDoc — the sweep just
        // offers the chance, sequentially, because the whole registry arriving
        // at the model at once is how bills and rate limits happen.
        if (await this.docs.refreshDocInBackground(project.key, kind)) generated += 1;
        else skipped += 1;
      }
    }
    return { generated, skipped };
  }
}
