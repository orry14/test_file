/**
 * Bootstrap the FIRST organization — the chicken-and-egg the app cannot solve
 * for itself.
 *
 * Self-serve org creation exists (POST /api/orgs), but it requires an identity
 * token, an identity token requires a delivered OTP, and a hosted deploy's
 * signup gate (`AUTH_ALLOWED_EMAIL_DOMAINS` / `AUTH_OPEN_SIGNUP`) may
 * deliberately be closed while the team is still setting up. This script cuts
 * the knot from the operator's side: it creates the org, its owner, and —
 * optionally — a whole roster in one run, writing through the same services
 * the API uses so nothing here can drift from the real code paths.
 *
 * Usage (from app/):
 *
 *   pnpm org:bootstrap -- --name "Napster" --slug napster \
 *     --owner owner@example.com \
 *     --domains napster.com,touchcast.com \
 *     [--csv ~/roster.csv] [--timezone America/New_York]
 *
 * Idempotent by slug: if the org already exists the run REFUSES to touch it
 * (rather than half-merging a second configuration into it) unless the only
 * remaining work is roster rows, which are themselves idempotent per person.
 * Safe to re-run after adding people to the CSV.
 *
 * The owner is created as an `active` member immediately — they sign in with
 * the normal OTP flow and land straight in the org. Everyone from the CSV is
 * `invited`: assignable at once, activated by their own first sign-in.
 */
import { readFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { MembershipsRepository } from '../modules/orgs/memberships.repository.js';
import { OrgsRepository } from '../modules/orgs/orgs.repository.js';
import { OrgsService } from '../modules/orgs/orgs.service.js';
import { parseRosterCsv } from '../modules/users/roster-import.js';
import { UsersService, deriveUserId } from '../modules/users/users.service.js';

interface Args {
  name: string;
  slug?: string;
  owner: string;
  domains: string[];
  csv?: string;
  timezone?: string;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const name = get('--name');
  const owner = get('--owner');
  if (!name || !owner) {
    console.error(
      'Usage: pnpm org:bootstrap -- --name "Org Name" --owner owner@example.com ' +
        '[--slug handle] [--domains a.com,b.com] [--csv roster.csv] [--timezone Area/City]',
    );
    process.exit(1);
  }
  return {
    name,
    slug: get('--slug'),
    owner: owner.toLowerCase(),
    domains: (get('--domains') ?? '')
      .split(',')
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean),
    csv: get('--csv'),
    timezone: get('--timezone'),
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  // A real Nest context — same module graph, same repositories, same driver
  // selection as the API. What works here works in the running app.
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });
  try {
    const orgs = app.get(OrgsService);
    const orgsRepo = app.get(OrgsRepository);
    const memberships = app.get(MembershipsRepository);
    const users = app.get(UsersService);

    // Refuse to re-configure an existing org. Everything about this script is
    // "first run" — a second run with different flags should not quietly
    // rewrite the tenant. Roster-only re-runs are the one sanctioned repeat.
    const slugToCheck = args.slug?.trim().toLowerCase();
    const existing = slugToCheck ? await orgsRepo.findBySlug(slugToCheck) : null;

    let orgId: string;
    let ownerId: string;
    if (existing) {
      console.log(`Org "${existing.name}" (${existing.slug}) already exists — roster-only mode.`);
      orgId = existing.id;
      ownerId = deriveUserId(args.owner);
    } else {
      // ensureUser gives the owner their deterministic identity row; createOrg
      // then makes them the owner with an active membership, exactly as the
      // self-serve endpoint would.
      const ownerUser = await users.ensureUser(args.owner);
      const created = await orgs.createOrg(
        { id: ownerUser.id, email: ownerUser.email },
        { name: args.name, slug: args.slug, timezone: args.timezone },
      );
      orgId = created.org.id;
      ownerId = ownerUser.id;
      console.log(`Created org "${created.org.name}" (${created.org.slug}) — owner ${args.owner}`);

      if (args.domains.length > 0) {
        await runInOrg({ orgId, userId: ownerId, role: 'owner' }, () =>
          orgs.updateCurrentOrg(orgId, { autoJoinDomains: args.domains }),
        );
        console.log(`Auto-join domains: ${args.domains.join(', ')}`);
      }
    }

    if (args.csv) {
      const parsed = parseRosterCsv(readFileSync(args.csv, 'utf8'));
      for (const err of parsed.errors) {
        console.warn(`  CSV line ${err.row}: ${err.reason}`);
      }
      // The import is org-scoped by design — run it in the org we just made,
      // acting as the owner, the same scope an org-token request would carry.
      const result = await runInOrg({ orgId, userId: ownerId, role: 'owner' }, () =>
        users.importRoster(ownerId, parsed.rows),
      );
      console.log(
        `Roster: ${result.created.length} added, ${result.skipped.length} already present, ` +
          `${result.errors.length} errors (of ${result.totalRows} rows)`,
      );
      for (const err of result.errors) {
        console.warn(`  row ${err.row} (${err.email ?? '?'}): ${err.reason}`);
      }
    }

    // Surface the end state so the operator can eyeball it before telling the
    // team to sign in.
    const roster = await runInOrg({ orgId, userId: ownerId, role: 'owner' }, () =>
      memberships.listForOrg(orgId),
    );
    console.log(`\nOrg ${orgId} now has ${roster.length} member(s):`);
    for (const m of roster) {
      console.log(`  ${m.email}  role=${m.role}  status=${m.status}`);
    }
    console.log('\nDone. Members sign in at the app with their email (OTP) and land in this org.');
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  console.error('Bootstrap failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
