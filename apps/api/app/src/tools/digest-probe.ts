/**
 * Reproduce the team-digest generation exactly as the server does it, against
 * whatever database DATABASE_URL points at, and say precisely where it fails.
 *
 *   pnpm build && node build/tools/digest-probe.js --org <slug> [--generate]
 *
 * The server's own fallback swallows every failure by design (a manager already
 * has the cached digest, and a device may produce a fresher one at any moment),
 * which is correct behaviour and also why a digest that had not regenerated in
 * eleven hours looked exactly like one that had nothing to do.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { OrgsRepository } from '../modules/orgs/orgs.repository.js';
import { MembershipsRepository } from '../modules/orgs/memberships.repository.js';
import { ReportService } from '../modules/ropeteam/report.service.js';
import { ReportLlmClient } from '../modules/ropeteam/report-llm.client.js';

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const slug = (flag(argv, '--org') ?? '').trim().toLowerCase();
  const doGenerate = argv.includes('--generate');
  const force = argv.includes('--force');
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
    console.log(`server key configured: ${llm.isConfigured()}`);
    console.log(`model: ${llm.model}`);

    await runInOrg({ orgId: org.id, userId: 'probe', role: 'admin' }, async () => {
      const admin = (await memberships.listForOrg(org.id)).find(
        (m) => m.role === 'admin' || m.role === 'owner',
      );
      if (!admin) {
        console.error('No admin membership to act as.');
        return;
      }
      console.log(`acting as: ${admin.email}`);

      const prep = await report.prepareDigest(admin.userId, {}, admin.role, force);
      console.log(`prepareDigest -> ${prep.status}`);
      if (prep.status !== 'ok') return;

      const chars = prep.prompt.length;
      console.log(`prompt: ${chars} chars (~${Math.round(chars / 4)} input tokens)`);
      console.log(`covers: ${prep.coveredMemberIds.length} member(s)`);

      if (!doGenerate) {
        console.log('\n(pass --generate to actually call the model)');
        return;
      }
      const capArg = flag(argv, '--max');
      const cap = capArg ? Number(capArg) : llm.digestMaxTokens;
      console.log(`max_tokens: ${cap}`);
      const started = Date.now();
      try {
        const json = (await llm.generateJson(prep.prompt, cap)) as {
          items?: unknown[];
          headline?: string;
        };
        console.log(`\nGENERATED ok in ${Math.round((Date.now() - started) / 1000)}s`);
        console.log(`items: ${json.items?.length ?? 0}`);
        console.log(`headline: ${String(json.headline ?? '').slice(0, 200)}`);
        // Generating proves the prompt works; only saving replaces what a
        // manager is actually looking at. Without this the probe reported a
        // clean story while the contaminated one stayed on the page.
        if (argv.includes('--save')) {
          const saved = await report.saveDigest(
            admin.userId,
            { from: prep.from, to: prep.to, label: prep.windowLabel },
            json,
            `${llm.model} (probe)`,
            admin.role,
            'server',
          );
          const h = saved.headline ?? '';
          const money = h.match(/[$£€]\s?[0-9,]+|\bspend\b|\bcostly\b|high-cost|\bcost\b/gi);
          console.log(`SAVED · money in stored headline: ${money ? money.join(' | ') : 'NONE'}`);
        }
      } catch (err) {
        console.log(`\nGENERATION FAILED after ${Math.round((Date.now() - started) / 1000)}s`);
        console.log(err instanceof Error ? err.message : String(err));
      }
    });
  } finally {
    await app.close();
  }
}

void main();
