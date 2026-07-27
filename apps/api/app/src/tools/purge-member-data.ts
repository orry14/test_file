/**
 * Delete synced activity from one member's snapshot — a project, a date range,
 * or both.
 *
 *   pnpm rope:purge -- --member abhi@bmuse.com --project scratch-repo
 *   pnpm rope:purge -- --member abhi@bmuse.com --before 2026-07-20
 *   pnpm rope:purge -- --member abhi@bmuse.com --project scratch-repo --confirm
 *
 * Dry run by default: it prints exactly what would go and changes nothing.
 * Add --confirm to write.
 *
 * Why --project also excludes: sessions merge by id on every sync, and the
 * desktop resends its whole since-historyFrom series on the first heartbeat of
 * a run — so a plain delete reappears within minutes. The project name is added
 * to the snapshot's excludedProjects list, which ingestion filters against, so
 * the purge sticks. Pass --keep-syncing to delete once without excluding.
 *
 * Date deletion is inherently one-off: to stop old activity being sent at all,
 * move the team-wide window forward instead (ROPETEAM_HISTORY_FROM).
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { MembershipsRepository } from '../modules/orgs/memberships.repository.js';
import { RopeteamRepository } from '../modules/ropeteam/ropeteam.repository.js';
import { deriveUserId } from '../modules/users/users.service.js';

interface Args {
  member: string;
  project?: string;
  before?: string;
  confirm: boolean;
  keepSyncing: boolean;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const member = get('--member');
  const project = get('--project');
  const before = get('--before');
  if (!member || (!project && !before)) {
    console.error(
      'Usage: pnpm rope:purge -- --member <email> [--project <name>] [--before <YYYY-MM-DD>] ' +
        '[--keep-syncing] [--confirm]',
    );
    process.exit(1);
  }
  if (before && Number.isNaN(Date.parse(before))) {
    console.error(`--before "${before}" is not a date I can read. Use YYYY-MM-DD.`);
    process.exit(1);
  }
  return {
    member: member.trim().toLowerCase(),
    project: project?.trim(),
    before,
    confirm: argv.includes('--confirm'),
    keepSyncing: argv.includes('--keep-syncing'),
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const memberships = app.get(MembershipsRepository);
    const repo = app.get(RopeteamRepository);

    // The snapshot is tenant-scoped, so we need the member's org before we can
    // read it. listForUser is the sanctioned cross-org lookup by user id.
    const userId = deriveUserId(args.member);
    const rows = (await memberships.listForUser(userId)).filter((m) => m.status !== 'deactivated');
    if (rows.length === 0) {
      console.error(`No active membership found for ${args.member}.`);
      process.exit(1);
    }
    if (rows.length > 1) {
      console.error(
        `${args.member} belongs to ${rows.length} orgs — this tool purges one snapshot, ` +
          'so run it against a single-org account or extend it with an --org flag.',
      );
      process.exit(1);
    }
    const orgId = rows[0].orgId;

    await runInOrg({ orgId, userId, role: 'owner' }, async () => {
      const snap = await repo.getSnapshot(userId);
      if (!snap) {
        console.error(`${args.member} has no synced snapshot yet — nothing to purge.`);
        process.exit(1);
      }

      const beforeMs = args.before ? new Date(args.before).getTime() : null;
      const projectKey = args.project?.toLowerCase();
      const matchesProject = (p?: string) => !!projectKey && (p ?? '').toLowerCase() === projectKey;
      const isOlder = (iso?: string | null) =>
        beforeMs !== null && !!iso && new Date(iso).getTime() < beforeMs;

      const keptSessions = snap.sessions.filter(
        (s) => !matchesProject(s.project) && !isOlder(s.startedAt ?? s.endedAt),
      );
      const keptCheckins =
        beforeMs === null ? snap.checkins : snap.checkins.filter((c) => !isOlder(c.ts));
      const keptCalls =
        beforeMs === null || !snap.checkinCalls
          ? snap.checkinCalls
          : snap.checkinCalls.filter((c) => !isOlder(c.ts));
      const keptTrail = beforeMs === null ? snap.trail : snap.trail.filter((p) => !isOlder(p.t));
      const keptDaily =
        beforeMs === null || !snap.dailyTrail
          ? snap.dailyTrail
          : snap.dailyTrail.filter((p) => !isOlder(p.t));

      const removed = {
        sessions: snap.sessions.length - keptSessions.length,
        checkins: snap.checkins.length - keptCheckins.length,
        calls: (snap.checkinCalls?.length ?? 0) - (keptCalls?.length ?? 0),
        trail: snap.trail.length - keptTrail.length,
        dailyTrail: (snap.dailyTrail?.length ?? 0) - (keptDaily?.length ?? 0),
      };

      console.log(`\n${args.member} · org ${orgId}`);
      if (args.project) console.log(`  project : ${args.project}`);
      if (args.before) console.log(`  before  : ${args.before}`);
      console.log(
        `  removes : ${removed.sessions} sessions, ${removed.checkins} check-ins, ` +
          `${removed.calls} calls, ${removed.trail} trail points, ${removed.dailyTrail} daily points`,
      );

      const excluded = new Set(snap.excludedProjects ?? []);
      const willExclude = projectKey && !args.keepSyncing && !excluded.has(projectKey);
      if (willExclude) console.log(`  excludes: "${args.project}" from future syncs`);

      if (!args.confirm) {
        console.log('\nDry run — nothing written. Re-run with --confirm to apply.\n');
        return;
      }

      if (willExclude && projectKey) excluded.add(projectKey);
      await repo.saveSnapshot({
        ...snap,
        sessions: keptSessions,
        checkins: keptCheckins,
        checkinCalls: keptCalls,
        trail: keptTrail,
        dailyTrail: keptDaily,
        excludedProjects: excluded.size ? [...excluded] : undefined,
      });
      console.log('\nDone.');
      // The window totals came off the member's machine, so they still count
      // the deleted work until their app next recomputes and re-sends them.
      if (removed.sessions > 0) {
        console.log(
          'Note: KPI window totals are device-computed and will keep including the removed ' +
            "work until that member's app syncs again.\n",
        );
      }
    });
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
