/**
 * Physically delete every stored activity record that predates the team-wide
 * history floor, for every member of every org.
 *
 *   pnpm rope:purge-floor                    # dry run, prints what would go
 *   pnpm rope:purge-floor -- --confirm       # writes
 *   pnpm rope:purge-floor -- --before 2026-07-23 --confirm
 *
 * The read path already hides pre-floor data, but hidden is not gone: it stays
 * in Postgres, in every backup, and in anything that reads a snapshot without
 * going through the clip. An org that moved its floor forward because members
 * were not ready to share older work needs the rows actually removed.
 *
 * Window aggregates are emptied rather than filtered. They arrive pre-summed
 * from each member's machine with no per-record detail behind them, so there is
 * nothing here to subtract — a stored `all` total simply cannot be corrected
 * server-side. They repopulate on the next sync from a client that clamps to the
 * floor (1.5.1+); an older client's aggregates are suppressed on read until then.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { OrgsRepository } from '../modules/orgs/orgs.repository.js';
import { RopeteamRepository } from '../modules/ropeteam/ropeteam.repository.js';
import { emptyWindows } from '../modules/ropeteam/ropeteam.types.js';
import { AppConfigService } from '../modules/config/config.service.js';

function floorFrom(argv: string[], configured: string | undefined): { iso: string; ms: number } {
  const i = argv.indexOf('--before');
  const raw = (i >= 0 ? argv[i + 1] : undefined) ?? process.env.ROPETEAM_HISTORY_FROM ?? configured;
  if (!raw || !raw.trim()) {
    console.error(
      'No history floor to purge below. Set ROPETEAM_HISTORY_FROM or pass --before <YYYY-MM-DD>.',
    );
    process.exit(1);
  }
  const ms = Date.parse(raw.trim());
  if (Number.isNaN(ms)) {
    console.error(`"${raw}" is not a date I can read. Use YYYY-MM-DD.`);
    process.exit(1);
  }
  return { iso: new Date(ms).toISOString(), ms };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const confirm = argv.includes('--confirm');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });

  try {
    const orgs = app.get(OrgsRepository);
    const repo = app.get(RopeteamRepository);
    let configured: string | undefined;
    try {
      configured = app.get(AppConfigService).ropeteam?.historyFrom;
    } catch {
      configured = undefined;
    }
    const floor = floorFrom(argv, configured);

    console.log(`\nHistory floor: ${floor.iso}`);
    console.log(confirm ? 'Mode: WRITING\n' : 'Mode: dry run — nothing will be written\n');

    // Keyed on LAST activity, matching the floor everywhere else: a session that
    // opened before the cutoff but is still being worked in is current data.
    const isOlder = (iso?: string | null) => !!iso && new Date(iso).getTime() < floor.ms;
    // Bucketed series get the same 24h grace the read path uses, so a device
    // clamping at its own local midnight is not read as a violation in UTC.
    const bucketFloor = floor.ms - 24 * 60 * 60 * 1000;
    const isOlderBucket = (iso?: string | null) => !!iso && new Date(iso).getTime() < bucketFloor;

    const total = {
      members: 0,
      touched: 0,
      sessions: 0,
      checkins: 0,
      calls: 0,
      trail: 0,
      daily: 0,
    };

    for (const org of await orgs.listAll()) {
      await runInOrg({ orgId: org.id, userId: 'system', role: 'owner' }, async () => {
        const snaps = await repo.listAllSnapshots();
        for (const snap of snaps) {
          total.members += 1;
          const sessions = snap.sessions.filter((s) => !isOlder(s.endedAt ?? s.startedAt));
          const checkins = snap.checkins.filter((c) => !isOlder(c.ts));
          const calls = snap.checkinCalls?.filter((c) => !isOlder(c.ts));
          const trail = snap.trail.filter((p) => !isOlderBucket(p.t));
          const daily = snap.dailyTrail?.filter((p) => !isOlderBucket(p.t));

          const cut = {
            sessions: snap.sessions.length - sessions.length,
            checkins: snap.checkins.length - checkins.length,
            calls: (snap.checkinCalls?.length ?? 0) - (calls?.length ?? 0),
            trail: snap.trail.length - trail.length,
            daily: (snap.dailyTrail?.length ?? 0) - (daily?.length ?? 0),
          };
          const anything = Object.values(cut).some((n) => n > 0);
          // A snapshot whose aggregates were built without the clamp still holds
          // pre-floor spend even when no individual record is out of range.
          // An already-emptied window has no marker either, so "no marker" alone
          // would flag every snapshot forever and rewrite it on every run. A
          // window with nothing in it has nothing pre-floor to remove.
          const staleWindows = Object.values(snap.windows ?? {}).some(
            (w) =>
              w &&
              (w.requests || w.cost || w.tokens) &&
              (typeof w.fromMs !== 'number' || w.fromMs < bucketFloor),
          );
          if (!anything && !staleWindows) continue;

          total.touched += 1;
          total.sessions += cut.sessions;
          total.checkins += cut.checkins;
          total.calls += cut.calls;
          total.trail += cut.trail;
          total.daily += cut.daily;

          const parts = [
            cut.sessions && `${cut.sessions} sessions`,
            cut.checkins && `${cut.checkins} check-ins`,
            cut.calls && `${cut.calls} calls`,
            cut.trail && `${cut.trail} trail`,
            cut.daily && `${cut.daily} daily`,
            staleWindows && 'window totals',
          ].filter(Boolean);
          console.log(`  ${snap.name ?? snap.id} — ${parts.join(', ')}`);

          if (!confirm) continue;
          const shotTs = Date.parse(snap.lastShot?.ts ?? '');
          await repo.saveSnapshot({
            ...snap,
            sessions,
            checkins,
            checkinCalls: calls,
            trail,
            dailyTrail: daily,
            windows: staleWindows ? emptyWindows() : snap.windows,
            lastShot:
              snap.lastShot && !Number.isNaN(shotTs) && shotTs < floor.ms ? null : snap.lastShot,
            ...(staleWindows
              ? { models: [], privateSessionCount: undefined, privateTotalCostUsd: undefined }
              : {}),
          });
        }

        // Generated prose predating floor enforcement never regenerates for an
        // idle member — it names pre-floor work verbatim, so it goes too.
        const artifacts = { reports: 0, stories: 0, digests: 0, preps: 0 };
        const floorIso = floor.iso;
        const stale = (windowFrom?: string) => (windowFrom ?? '') < floorIso;
        for (const doc of await repo.listAllReports()) {
          if (!stale(doc.windowFrom)) continue;
          artifacts.reports += 1;
          if (confirm) await repo.deleteReport(doc.memberId, doc.windowFrom, doc.windowLabel);
        }
        for (const snap of snaps) {
          for (const doc of await repo.listStoriesForMember(snap.id)) {
            if (!stale(doc.windowFrom)) continue;
            artifacts.stories += 1;
            if (confirm) await repo.deleteStory(doc.memberId, doc.windowFrom);
          }
        }
        for (const doc of await repo.listAllDigests()) {
          if (!stale(doc.windowFrom)) continue;
          artifacts.digests += 1;
          if (confirm) await repo.deleteDigest(doc.windowFrom);
        }
        for (const snap of snaps) {
          for (const doc of await repo.listPrepsForMember(snap.id)) {
            if (!stale(doc.windowFrom)) continue;
            artifacts.preps += 1;
            if (confirm) await repo.deletePrep(doc.memberId, doc.windowFrom);
          }
        }
        if (artifacts.reports || artifacts.stories || artifacts.digests || artifacts.preps) {
          console.log(
            `  artifacts below floor — ${artifacts.reports} reports, ` +
              `${artifacts.stories} stories, ${artifacts.digests} digests, ${artifacts.preps} preps`,
          );
        }
      });
    }

    console.log(
      `\n${total.touched} of ${total.members} snapshots affected — ` +
        `${total.sessions} sessions, ${total.checkins} check-ins, ${total.calls} calls, ` +
        `${total.trail} trail points, ${total.daily} daily points`,
    );
    console.log(
      confirm
        ? 'Done. Window totals rebuild on the next sync from a 1.5.1+ client.\n'
        : 'Dry run — nothing written. Re-run with --confirm to apply.\n',
    );
  } finally {
    await app.close();
  }
}

void main();
