/**
 * Rewrite stored sync envelopes that still hold a verbatim payload, replacing it
 * with the content-free digest ingest writes now. Every org, every member.
 *
 *   pnpm rope:digest-events                  # dry run, prints the counts
 *   pnpm rope:digest-events -- --confirm     # writes
 *
 * Ingest stopped keeping payloads, but rows accepted before that still carry
 * session titles, descriptions, sub-task summaries, projects and costs — and they
 * live for 90 days where an admin can read them. Run this once at deploy and the
 * whole class of problem is gone: a retraction has nothing left to reach into.
 *
 * The expiry is preserved, not restarted — an UPDATE without a TTL keeps
 * `expires_at`, so a row 80 days into its 90 still has 10 left afterwards.
 *
 * Digesting a row drops its `body`, so it stops matching the query that selected
 * it. Paging is therefore just "read a page, rewrite it, ask again" — no offset
 * to keep straight, and a second run is one empty query per org.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { OrgsRepository } from '../modules/orgs/orgs.repository.js';
import { RopeteamRepository } from '../modules/ropeteam/ropeteam.repository.js';
import { LEGACY_DIGEST_PAGE, digestEnvelopeBody } from '../modules/ropeteam/ropeteam.types.js';

async function main(): Promise<void> {
  const confirm = process.argv.slice(2).includes('--confirm');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });

  try {
    const orgs = app.get(OrgsRepository);
    const repo = app.get(RopeteamRepository);

    console.log(confirm ? '\nMode: WRITING\n' : '\nMode: dry run — nothing will be written\n');

    let total = 0;
    for (const org of await orgs.listAll()) {
      await runInOrg({ orgId: org.id, userId: 'system', role: 'owner' }, async () => {
        const pending = await repo.countEventsWithStoredBody(null);
        if (!confirm) {
          total += pending;
          if (pending) console.log(`  ${org.name} — ${pending} envelopes`);
          return;
        }

        // Bounded by the count we started from, so a rewrite that somehow left the
        // body in place stops rather than reselecting the same page forever. New
        // envelopes arriving mid-run are already digested, so this cannot grow.
        let digested = 0;
        for (let pass = 0; pass <= Math.ceil(pending / LEGACY_DIGEST_PAGE); pass++) {
          const page = await repo.listEventsWithStoredBody(null, LEGACY_DIGEST_PAGE);
          if (page.length === 0) break;
          for (const { body, ...rest } of page) {
            await repo.saveDigestedEvent({ ...rest, digest: digestEnvelopeBody(body ?? {}) });
          }
          digested += page.length;
        }
        total += digested;
        if (pending) console.log(`  ${org.name} — ${digested} of ${pending} envelopes digested`);
      });
    }

    console.log(
      confirm
        ? `\n${total} envelopes digested. Their 90-day expiry is unchanged.\n`
        : `\n${total} envelopes still hold a payload. Re-run with --confirm to digest them.\n`,
    );
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
