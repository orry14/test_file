/**
 * One member's progress story, generated exactly as the server does it, with the
 * numbers that decide whether the budget and the timeout still fit.
 *
 * Sibling of report-probe.ts. A story fails differently from a report and that
 * is the point of measuring it: a report is JSON, so a truncated one fails to
 * parse and is discarded, while prose cut mid-sentence saves cleanly and reads
 * like a finished story to the manager looking at it.
 *
 *   pnpm build && node build/tools/story-probe.js --org <slug> --email X [--generate]
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { OrgsRepository } from '../modules/orgs/orgs.repository.js';
import { MembershipsRepository } from '../modules/orgs/memberships.repository.js';
import { StoryService } from '../modules/ropeteam/story.service.js';
import { StoryLlmClient } from '../modules/ropeteam/story-llm.client.js';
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
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });

  try {
    const orgs = app.get(OrgsRepository);
    const memberships = app.get(MembershipsRepository);
    const story = app.get(StoryService);
    const llm = app.get(StoryLlmClient);

    const org = slug ? await orgs.findBySlug(slug) : (await orgs.listAll())[0];
    if (!org) {
      console.error(slug ? `No org "${slug}".` : 'No orgs.');
      process.exit(1);
    }
    console.log(`org: ${org.name} (${org.slug}) · model: ${llm.model}`);

    await runInOrg({ orgId: org.id, userId: 'probe', role: 'admin' }, async () => {
      const all = await memberships.listForOrg(org.id);
      const admin = all.find((m) => m.role === 'admin' || m.role === 'owner');
      const target = email ? all.find((m) => (m.email ?? '').toLowerCase() === email) : admin;
      if (!admin || !target) {
        console.error(email ? `No membership for ${email}.` : 'No admin membership.');
        return;
      }
      const from = digestWindowFrom('Asia/Kolkata');
      const prep = await story.prepareForPush(admin.userId, target.userId, {
        from,
        label: 'This Week',
      });
      console.log(`member: ${target.email} · prepareForPush -> ${prep.status}`);
      // 'up_to_date' only means a cached story exists; --generate forces a fresh
      // one anyway. Only a genuine lack of evidence is a reason to stop.
      if (prep.status === 'insufficient') return;
      if (prep.status === 'ok') console.log(`prompt: ${prep.prompt.length} chars`);
      if (!doGenerate) {
        console.log('(pass --generate to actually call the model)');
        return;
      }

      const t0 = Date.now();
      let text: string;
      try {
        // The real server path — it assembles the evidence itself. Feeding it
        // prep.prompt instead would double-wrap, since prepareForPush already
        // returns a fully built prompt.
        const s = await story.generate(
          admin.userId,
          target.userId,
          { from, label: 'This Week' },
          { refresh: true },
        );
        text = s.narrative ?? '';
      } catch (err) {
        console.log(`FAILED after ${Math.round((Date.now() - t0) / 1000)}s`);
        console.log(`  ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      const secs = Math.round((Date.now() - t0) / 1000);
      const [headline, ...rest] = text.split(/\n\s*\n/);
      const paras = rest.map((t) => t.trim()).filter(Boolean);
      const words = text.split(/\s+/).filter(Boolean).length;
      console.log(`GENERATED in ${secs}s`);
      console.log(
        `  ${words} words · ${text.length} chars (~${Math.round(text.length / 4)} tokens out)`,
      );
      console.log(`  headline: ${headline.length} chars`);
      console.log(
        `  paragraphs: ${paras.length} · ${paras.map((p) => p.split(/\s+/).length).join(', ')} words`,
      );
      // The two ceilings this call lives inside, stated against what it used.
      console.log(`  budget headroom: ~${Math.round(text.length / 4)} of 2200 tokens`);
      console.log(`  timeout headroom: ${secs}s of 180s (server) / 240s (member CLI)`);
      console.log(`  streaming needed above ~300s of writing: ${secs > 200 ? 'YES' : 'no'}`);
      if (argv.includes('--print')) {
        console.log('\n--- narrative ---');
        console.log(text);
        console.log('--- end ---');
      }
    });
  } finally {
    await app.close();
  }
}

void main();
