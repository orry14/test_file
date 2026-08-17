/**
 * One project's doc (PRD or decision log), prepared exactly as the server does
 * it, with the numbers that decide whether the budgets still fit.
 *
 * Sibling of report-probe.ts and story-probe.ts. Run this before widening what
 * a doc prompt asks for — the output budget is part of the format.
 *
 *   pnpm build && node build/tools/doc-probe.js --org <slug> --project <key> [--kind prd|decisions] [--generate] [--print]
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { OrgsRepository } from '../modules/orgs/orgs.repository.js';
import { RopeteamRepository } from '../modules/ropeteam/ropeteam.repository.js';
import { DocService } from '../modules/ropeteam/doc.service.js';
import { DocLlmClient } from '../modules/ropeteam/doc-llm.client.js';

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const slug = (flag(argv, '--org') ?? '').trim().toLowerCase();
  const projectKey = (flag(argv, '--project') ?? '').trim().toLowerCase();
  const kindArg = (flag(argv, '--kind') ?? 'prd').trim();
  const kind = kindArg === 'decisions' ? 'decisions' : 'prd';
  const doGenerate = argv.includes('--generate');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });

  try {
    const orgs = app.get(OrgsRepository);
    const repo = app.get(RopeteamRepository);
    const docs = app.get(DocService);
    const llm = app.get(DocLlmClient);

    const org = slug ? await orgs.findBySlug(slug) : (await orgs.listAll())[0];
    if (!org) {
      console.error(slug ? `No org "${slug}".` : 'No orgs.');
      process.exit(1);
    }
    const budget = kind === 'prd' ? llm.prdMaxTokens : llm.decisionsMaxTokens;
    console.log(`org: ${org.name} (${org.slug}) · model: ${llm.model} · budget: ${budget} tokens`);

    await runInOrg({ orgId: org.id, userId: 'probe', role: 'owner' }, async () => {
      if (!projectKey) {
        const all = await repo.listProjects();
        console.log(`projects (${all.length}):`);
        for (const p of all.slice(0, 40)) {
          console.log(`  ${p.key} · ${p.members.length} member(s)`);
        }
        console.log('(pass --project <key> to probe one)');
        return;
      }

      const prep = await docs.prepareDoc('probe', { projectKey, kind, force: true }, 'owner');
      console.log(`project: ${projectKey} · kind: ${kind} · prepareDoc -> ${prep.status}`);
      if (prep.status !== 'ok') return;
      console.log(
        `prompt: ${prep.prompt.length} chars (~${Math.round(prep.prompt.length / 4)} tokens in) · ` +
          `evidence: ${prep.evidence.sessions} sessions, ${prep.evidence.members} member(s) · rev ${prep.rev}`,
      );
      if (!doGenerate) {
        console.log('(pass --generate to actually call the model)');
        return;
      }

      const t0 = Date.now();
      let data: unknown;
      try {
        data = await llm.generateJson(prep.prompt, budget);
      } catch (err) {
        console.log(`FAILED after ${Math.round((Date.now() - t0) / 1000)}s`);
        console.log(`  ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      const secs = Math.round((Date.now() - t0) / 1000);
      const json = JSON.stringify(data);
      console.log(`GENERATED in ${secs}s`);
      console.log(
        `  ${json.length} chars (~${Math.round(json.length / 4)} of ${budget} tokens out)`,
      );
      const saved = await docs.saveDoc(
        'probe',
        projectKey,
        kind,
        data,
        llm.model,
        'server',
        'owner',
      );
      if (!saved) {
        console.log('  save: no change (e.g. no new decisions) — nothing stored');
      } else {
        console.log(
          `  saved: rev ${saved.rev} · note: ${saved.changeNotes[saved.changeNotes.length - 1]}`,
        );
        if (kind === 'prd') {
          for (const s of saved.sections ?? []) {
            console.log(`    ${s.key}: ${s.body.length} chars`);
          }
        } else {
          console.log(`    entries: ${saved.entries?.length ?? 0}`);
        }
      }
      console.log(`  timeout headroom: ${secs}s of 420s (member CLI)`);
      if (argv.includes('--print')) {
        console.log('\n--- payload ---');
        console.log(JSON.stringify(data, null, 2));
        console.log('--- end ---');
      }
    });
  } finally {
    await app.close();
  }
}

void main();
