/**
 * Reproduce one member's work-report generation exactly as the server does it,
 * and measure what came back.
 *
 * Twin of digest-probe.ts, and here for the same reason: the server's report
 * refresh is fire-and-forget, so a report that failed to generate looks exactly
 * like one with nothing new to say — the page keeps showing the previous one.
 * The digest hid two stacked ceilings behind that same silence for a day.
 *
 *   pnpm build && node build/tools/report-probe.js --org <slug> [--email x] [--generate]
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { OrgsRepository } from '../modules/orgs/orgs.repository.js';
import { MembershipsRepository } from '../modules/orgs/memberships.repository.js';
import { ReportService } from '../modules/ropeteam/report.service.js';
import { ReportLlmClient } from '../modules/ropeteam/report-llm.client.js';
import { digestWindowFrom } from '../modules/ropeteam/digest-window.js';

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const slug = (flag(argv, '--org') ?? '').trim().toLowerCase();
  const email = (flag(argv, '--email') ?? '').trim().toLowerCase();
  const doGenerate = argv.includes('--generate');
  const maxTokens = Number(flag(argv, '--max') ?? 0) || undefined;
  const doSave = argv.includes('--save');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });

  try {
    const orgs = app.get(OrgsRepository);
    const memberships = app.get(MembershipsRepository);
    const report = app.get(ReportService);
    const llm = app.get(ReportLlmClient);

    const org = slug ? await orgs.findBySlug(slug) : (await orgs.listAll())[0];
    if (!org) {
      console.error(slug ? `No org "${slug}".` : 'No orgs.');
      process.exit(1);
    }
    console.log(`org: ${org.name} (${org.slug})`);
    console.log(`model: ${llm.model} · report ceiling: ${maxTokens ?? llm.reportMaxTokens} tokens`);

    await runInOrg({ orgId: org.id, userId: 'probe', role: 'admin' }, async () => {
      const all = await memberships.listForOrg(org.id);
      const admin = all.find((m) => m.role === 'admin' || m.role === 'owner');
      const target = email ? all.find((m) => (m.email ?? '').toLowerCase() === email) : admin;
      if (!admin || !target) {
        console.error(email ? `No membership for ${email}.` : 'No admin membership.');
        return;
      }
      const from = digestWindowFrom(
        await (report as never as { orgTimeZone(): Promise<string> }).orgTimeZone(),
      );
      console.log(`member: ${target.email} · window from ${from}`);

      const prep = await report.prepareReport(admin.userId, target.userId, {
        from,
        label: 'This Week',
      });
      console.log(`prepareReport -> ${prep.status}`);
      if (prep.status !== 'ok') return;

      console.log(
        `prompt: ${prep.prompt.length} chars (~${Math.round(prep.prompt.length / 4)} tokens in)`,
      );
      console.log(`evidence: ${JSON.stringify(prep.evidence)}`);
      if (argv.includes('--dump-prompt')) {
        const fs = await import('node:fs');
        fs.writeFileSync(String(flag(argv, '--dump-prompt')), prep.prompt);
        console.log('prompt written');
        return;
      }
      if (!doGenerate) {
        console.log('(pass --generate to actually call the model)');
        return;
      }

      const t0 = Date.now();
      let json: unknown;
      try {
        json = await llm.generateJson(prep.prompt, maxTokens ?? llm.reportMaxTokens);
      } catch (err) {
        console.log(`FAILED after ${Math.round((Date.now() - t0) / 1000)}s`);
        console.log(`  ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      const secs = Math.round((Date.now() - t0) / 1000);
      if (!json || typeof json !== 'object') {
        console.log(`UNUSABLE after ${secs}s — reply did not parse as JSON`);
        return;
      }
      const raw = JSON.stringify(json);
      // The model does NOT return the spine — the server builds that from the
      // sessions and merges this prose onto it by block id. So measure what the
      // model is actually contracted to produce, not the assembled report.
      const r = json as {
        headline?: string;
        blocks?: { id?: string; headline?: string; detail?: string; bullets?: string[] }[];
        days?: { date?: string; summary?: string }[];
        items?: unknown[];
      };
      const blocks = r.blocks ?? [];
      const days = r.days ?? [];
      console.log(
        `GENERATED in ${secs}s · ${raw.length} chars (~${Math.round(raw.length / 4)} tokens out)`,
      );
      console.log(`  headline: ${(r.headline ?? '').length} chars`);
      console.log(
        `  blocks written: ${blocks.length} · day summaries: ${days.length} · items: ${(r.items ?? []).length}`,
      );
      const withDetail = blocks.filter((b) => (b.detail ?? '').length > 0).length;
      const bullets = blocks.reduce((s, b) => s + (b.bullets ?? []).length, 0);
      console.log(
        `  blocks with detail: ${withDetail}/${blocks.length} · bullets total: ${bullets}`,
      );
      const prose =
        (r.headline ?? '').length +
        days.reduce((s, d) => s + (d.summary ?? '').length, 0) +
        blocks.reduce(
          (s, b) =>
            s +
            (b.headline ?? '').length +
            (b.detail ?? '').length +
            (b.bullets ?? []).join(' ').length,
          0,
        );
      console.log(`  total prose the manager reads: ${prose} chars`);

      if (!doSave) return;
      // Generating is not storing. saveReport is where the model's prose is
      // merged onto the spine the SERVER built from the sessions, and where
      // every number is replaced by one we computed — so this is the only step
      // that proves a manager would actually see a timeline.
      const saved = await report.saveReport(
        admin.userId,
        target.userId,
        { from, label: 'This Week' },
        json,
        undefined,
        'server',
      );
      const sDays = saved.days ?? [];
      const sBlocks = sDays.flatMap((d) => d.blocks ?? []);
      console.log(`SAVED · days: ${sDays.length} · blocks: ${sBlocks.length}`);
      console.log(
        `  blocks with headline: ${sBlocks.filter((b) => (b.headline ?? '').length > 0).length}/${sBlocks.length}` +
          ` · with detail: ${sBlocks.filter((b) => (b.detail ?? '').length > 0).length}/${sBlocks.length}`,
      );
      for (const d of sDays) {
        console.log(
          `  ${d.date}: ${d.blocks.length} blocks · day effort ${d.effort?.tokens ?? 0}` +
            (d.summary ? ' · has summary' : ''),
        );
        for (const b of d.blocks) {
          const bb = b as { spanning?: boolean; since?: string; effort?: { tokens?: number } };
          if (bb.spanning) {
            console.log(
              `     CONTINUED since ${bb.since ?? '?'} · tokens ${bb.effort?.tokens ?? 0}`,
            );
          }
        }
      }
    });
  } finally {
    await app.close();
  }
}

void main();
