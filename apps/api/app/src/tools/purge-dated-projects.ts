/**
 * Remove canonical projects whose name is a date-stamped copy of a real repo —
 * companion-app-11082026, foo-2026-08-11, and their kin — along with the chat
 * channel each one spawned.
 *
 *   pnpm rope:purge-dated                 # dry run, lists what would go
 *   pnpm rope:purge-dated -- --confirm    # writes
 *   pnpm rope:purge-dated -- --also=a,b   # also remove these exact keys/names
 *
 * `--also` names projects outright, bypassing the date heuristic — for the
 * `-v1-dev` / `-v1-2` variants a trailing-date match can't reach. It only
 * deletes what an operator types, so it carries no false-positive risk.
 *
 * The desktop now names a repo by its manifest and strips a trailing date stamp
 * (dataReader.cjs), so these docs stop being created — but ones already stored
 * linger, and every one minted a `channel:project:<org>:<key>` room nobody wants.
 * This deletes the ROPE_PROJECT row and cascades its room.
 *
 * Ordering caveat: a member still on an OLD desktop keeps sending the stamped
 * name, so ingest re-creates the doc on their next sync. Run this only once the
 * fixed desktop has rolled out, or expect a few to reappear until it has.
 * Digests, the directory and the room list all derive live and self-heal on the
 * next rebuild — nothing here needs a manual reindex.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { OrgsRepository } from '../modules/orgs/orgs.repository.js';
import { RopeteamRepository } from '../modules/ropeteam/ropeteam.repository.js';
import { ChatRepository } from '../modules/chat/chat.repository.js';
import { projectChannelKey } from '../modules/chat/chat.types.js';

// Mirrors dataReader.cjs: an 8-digit tail is a date stamp only if it reads as
// one — yyyymmdd or ddmmyyyy. data-12345678 is not a date and must not strip.
function isDateish(tok: string): boolean {
  const d = tok.replace(/[-_.]/g, '');
  if (d.length !== 8) return false;
  const y1 = +d.slice(0, 4);
  if (
    y1 >= 1990 &&
    y1 <= 2099 &&
    +d.slice(4, 6) >= 1 &&
    +d.slice(4, 6) <= 12 &&
    +d.slice(6, 8) >= 1 &&
    +d.slice(6, 8) <= 31
  )
    return true;
  const y2 = +d.slice(4, 8);
  if (
    y2 >= 1990 &&
    y2 <= 2099 &&
    +d.slice(2, 4) >= 1 &&
    +d.slice(2, 4) <= 12 &&
    +d.slice(0, 2) >= 1 &&
    +d.slice(0, 2) <= 31
  )
    return true;
  return false;
}

// The stem a date-stamped copy collapses to. Empty when the name carries no
// real date — those projects are left alone.
function stemOf(name: string): string | null {
  const s = String(name ?? '');
  const m = s.match(
    /^(.*?)[-_ ](\d{8}|\d{4}[-_.]\d{2}[-_.]\d{2}|\d{2}[-_.]\d{2}[-_.]\d{4})(?:[-_ ]v\d+)?$/i,
  );
  if (!m || !isDateish(m[2]) || !m[1]) return null;
  return m[1];
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const confirm = argv.includes('--confirm');
  const also = new Set(
    (argv.find((a) => a.startsWith('--also='))?.slice('--also='.length) ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });

  try {
    const orgs = app.get(OrgsRepository);
    const repo = app.get(RopeteamRepository);
    const chat = app.get(ChatRepository);

    console.log(confirm ? '\nMode: WRITING\n' : '\nMode: dry run — nothing will be written\n');

    let orgsTouched = 0;
    let projectsCut = 0;

    for (const org of await orgs.listAll()) {
      await runInOrg({ orgId: org.id, userId: 'system', role: 'owner' }, async () => {
        const projects = await repo.listProjects();
        const dated = projects
          .map((p) => ({ p, stem: stemOf(p.name) }))
          .filter((x): x is { p: (typeof projects)[number]; stem: string } => x.stem !== null);
        const named = also.size
          ? projects
              .filter((p) => also.has(p.id) || also.has(p.key) || also.has(p.name))
              .filter((p) => !dated.some((d) => d.p.id === p.id))
              .map((p) => ({ p, stem: null as string | null }))
          : [];
        const cuts = [...dated, ...named];
        if (!cuts.length) return;

        orgsTouched += 1;
        console.log(`${org.slug ?? org.id}`);
        for (const { p, stem } of cuts) {
          projectsCut += 1;
          const last =
            p.members
              .map((m) => m.lastActiveAt)
              .sort()
              .at(-1) ?? '—';
          console.log(
            `  ${p.name} → ${stem ?? '(named)'}  (${p.members.length} members, last ${last})`,
          );
          if (!confirm) continue;
          await repo.deleteProject(p.id);
          await chat.deleteThreadCascade(projectChannelKey(org.id, p.key));
        }
      });
    }

    console.log(
      `\n${projectsCut} dated project${projectsCut === 1 ? '' : 's'} across ${orgsTouched} org${orgsTouched === 1 ? '' : 's'}.`,
    );
    console.log(
      confirm
        ? 'Done. Rooms and digests self-heal on the next sync from a fixed client.\n'
        : 'Dry run — nothing written. Re-run with --confirm to apply.\n',
    );
  } finally {
    await app.close();
  }
}

void main();
