/**
 * Who is generating on their own machine, and who is generating on our bill.
 *
 *   pnpm gen:sources                     # every org
 *   pnpm gen:sources -- --slug napster   # one org, listing the members
 *
 * Every report is written either on the member's own machine, through their own
 * Claude subscription (`source: 'device'`, free to us), or server-side with
 * ROPETEAM_STORY_API_KEY when that machine could not (`source: 'server'`, ours).
 *
 * The fallback is deliberate and it works — nobody's report goes missing. That
 * is exactly why this script exists: a member whose local generation has NEVER
 * worked looks identical, from every screen, to one whose machine is healthy.
 * Measured when this was written: 13 of 36 members had an enrolled, active
 * desktop app and not one device-generated report between them. At pilot size
 * that is a rounding error; at the headcounts being signed it is the bill.
 *
 * Counted per org under `runInOrg`, not through `queryDocsAcrossOrgs` — a third
 * cross-tenant read is a security review, and this needs no such thing.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { OrgsRepository } from '../modules/orgs/orgs.repository.js';
import { MembershipsRepository } from '../modules/orgs/memberships.repository.js';
import { RopeteamRepository } from '../modules/ropeteam/ropeteam.repository.js';
import type { Org } from '../modules/orgs/orgs.types.js';

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

type Row = { memberId: string; device: number; server: number };

function tally(rows: { memberId: string; source?: string }[]): Row[] {
  const by = new Map<string, Row>();
  for (const r of rows) {
    if (!r.memberId) continue;
    const cur = by.get(r.memberId) ?? { memberId: r.memberId, device: 0, server: 0 };
    if (r.source === 'server') cur.server += 1;
    else if (r.source === 'device') cur.device += 1;
    by.set(r.memberId, cur);
  }
  return [...by.values()];
}

const pct = (n: number, total: number) => (total ? `${Math.round((n / total) * 100)}%` : '—');

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const slug = flag(argv, '--slug')?.trim().toLowerCase();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });

  try {
    const orgs = app.get(OrgsRepository);
    const repo = app.get(RopeteamRepository);
    const memberships = app.get(MembershipsRepository);

    const targets = slug ? [await orgs.findBySlug(slug)] : await orgs.listAll();
    if (slug && !targets[0]) {
      console.error(`No org with slug "${slug}".`);
      process.exit(1);
    }

    for (const org of targets as Org[]) {
      await runInOrg({ orgId: org.id, userId: 'system', role: 'owner' }, async () => {
        const reports = await repo.listAllReports();
        const rows = tally(reports as unknown as { memberId: string; source?: string }[]);
        const device = rows.reduce((n, r) => n + r.device, 0);
        const server = rows.reduce((n, r) => n + r.server, 0);
        const total = device + server;
        if (!total) {
          console.log(`\n${org.name} (${org.slug})  no reports yet`);
          return;
        }

        // A member with no device report AND no server report has simply not
        // been reported on; only those with server reports are costing us.
        const never = rows.filter((r) => r.device === 0 && r.server > 0);
        console.log(
          `\n${org.name} (${org.slug})\n` +
            `  reports           ${total}\n` +
            `  on member machines ${device}  ${pct(device, total)}  (free)\n` +
            `  on our servers     ${server}  ${pct(server, total)}  (ours)\n` +
            `  members never generating locally  ${never.length} of ${rows.length}`,
        );

        if (!slug || !never.length) return;
        const emailById = new Map<string, string>();
        for (const m of await memberships.listForOrg(org.id)) {
          const rec = m as unknown as { userId?: string; email?: string };
          if (rec.userId) emailById.set(rec.userId, rec.email ?? rec.userId);
        }
        console.log('\n  Never generated locally — their machine cannot reach a model:');
        for (const r of never.sort((a, b) => b.server - a.server)) {
          console.log(
            `    ${(emailById.get(r.memberId) ?? r.memberId).padEnd(38)} ${r.server} on us`,
          );
        }
      });
    }
    console.log('');
  } finally {
    await app.close();
  }
}

void main();
