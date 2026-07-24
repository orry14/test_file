/**
 * Seed check-in docs for TODAY for the DEMO roster, so the admin digest has
 * something to show in a demo. Writes through the same TwinRepository + Cosmos
 * wiring as the API, so these are real documents in the demo container — not a
 * frontend mock.
 *
 * DEMO ONLY. The content here is invented, and invented activity must never be
 * attributed to a real teammate. The script hard-refuses to run unless
 * DATA_MODE=demo; there is no flag to override that.
 *
 * Idempotent per day: the check-in id is `${memberId}:${date}`, so re-running
 * overwrites today's entries rather than duplicating.
 *
 * Run (from app/):  pnpm seed:checkins:demo
 *   (run `pnpm seed:users:demo` first so the demo members exist on the roster.)
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { UsersService } from '../modules/users/users.service.js';
import { TwinRepository } from '../modules/twin/twin.repository.js';
import { AppConfigService } from '../modules/config/config.service.js';

// Same team-timezone "day" the check-in flow uses — must match so the digest's
// date filter finds these rows.
const TEAM_TZ = process.env.TEAM_TIMEZONE || 'Asia/Kolkata';
const today = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TEAM_TZ }).format(new Date());

interface SeedCheckin {
  email: string;
  summary: string;
  status?: 'completed' | 'in_progress';
  /** Each string becomes a blocker → the member is surfaced as an escalation. */
  blockers?: string[];
}

/** Check-ins for the DEMO roster (see DEMO_TEAM_EMAILS in seed-users.ts). */
const DEMO_SEED: SeedCheckin[] = [
  {
    email: 'ada.lovelace@napster.com',
    summary: 'Finished the analytical-engine loop notes; two PRs in review.',
  },
  {
    email: 'grace.hopper@napster.com',
    summary: 'Compiler pass green; debugging a moth in the pipeline.',
    blockers: ['Blocked — waiting on hardware access from ops (1 day).'],
  },
  {
    email: 'katherine.johnson@napster.com',
    summary: 'Verified the trajectory math; handed figures to QA.',
  },
  {
    email: 'linus.torvalds@napster.com',
    summary: 'Merged the kernel scheduler tweak; reviewing patches.',
    status: 'in_progress',
  },
  {
    email: 'margaret.hamilton@napster.com',
    summary: 'Wrote priority-display recovery tests for the guidance module.',
    blockers: ['Blocked — pending sign-off on the error-handling spec.'],
  },
  {
    email: 'barbara.liskov@napster.com',
    summary: 'Refactored the abstraction layer; substitution tests pass.',
  },
];

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const users = app.get(UsersService);
  const repo = app.get(TwinRepository);
  const config = app.get(AppConfigService);

  // Demo-only, and not negotiable. This script writes invented activity; the
  // only place invented activity belongs is the demo dataset. It used to carry
  // a second, "real" roster and write it to the real container whenever
  // DATA_MODE was unset — which is exactly how fabricated check-ins ended up
  // attributed to real teammates in production. Real check-ins come from real
  // people using the app, and from nowhere else.
  if (!config.isDemo) {
    console.error(
      `Refusing to run: this seeder writes invented check-ins and is demo-only.\n` +
        `  DATA_MODE is "${config.dataMode}", which targets container "${config.cosmosDb.dataContainerName}".\n` +
        `  Re-run as:  pnpm seed:checkins:demo   (or set DATA_MODE=demo)`,
    );
    await app.close();
    process.exit(1);
  }

  const seed = DEMO_SEED;
  console.log(
    `Seeding DEMO check-ins (${seed.length}) → container "${config.cosmosDb.dataContainerName}"\n`,
  );

  const day = today();
  const now = new Date().toISOString();
  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (const e of seed) {
    try {
      const u = await users.findByEmail(e.email);
      if (!u) {
        skipped++;
        console.log(`? ${e.email} (not on roster — run pnpm seed:users first)`);
        continue;
      }
      const status = e.status ?? 'completed';
      await repo.upsertCheckin({
        id: `${u.id}:${day}`,
        memberId: u.id,
        date: day,
        status,
        summary: e.summary,
        blockers: (e.blockers ?? []).map((text) => ({ text, detectedAt: now })),
        completedVia: 'chat',
        startedAt: now,
        ...(status === 'completed' ? { completedAt: now } : {}),
      });
      created++;
      console.log(`+ ${e.email} → ${status}${e.blockers?.length ? ' · BLOCKER' : ''}`);
    } catch (err) {
      failed++;
      console.error(`! ${e.email}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(`\nDone — ${created} check-ins for ${day}, skipped ${skipped}, failed ${failed}.`);
  await app.close();
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
