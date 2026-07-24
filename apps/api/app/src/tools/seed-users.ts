/**
 * Seed a roster — creates each person as an `invited` user at their
 * deterministic id (same id they'll keep after first OTP sign-in).
 *
 * WHERE THE PEOPLE COME FROM — and why no real ones live in this file:
 *
 *   --csv <file>    Parse a roster CSV and seed everyone in it, using the exact
 *                   parser behind the admin UI's bulk import, so a file that
 *                   works here works there. **This is how a real team is
 *                   loaded.** A real roster is customer data: it belongs in the
 *                   file the customer hands over (or exports from their HR
 *                   system), read at run time and never committed. This script
 *                   used to carry ~35 colleagues' names and addresses in
 *                   source control, where they were backed up, cloned and
 *                   grepped forever by everyone who ever touched the repo.
 *                   They are gone. Please don't put them back.
 *
 *   (no flag)       A small, obviously-fictional sample roster with the same
 *                   shape as a real one — an admin, members, a few interns, one
 *                   person on a second allowed domain — so the app can be
 *                   exercised end to end without inventing people by hand.
 *
 *   DATA_MODE=demo  The demo cast, written to the demo container.
 *
 * Idempotent: someone already on the roster (any status) is skipped, so the
 * script is safe to re-run after adding people.
 *
 * Run (from app/):  pnpm seed:users --confirm-real --csv ~/roster.csv
 * (builds first — this compiles to build/tools/seed-users.js and boots the
 * real Nest context, so it writes through the same UsersService + Cosmos
 * wiring as the API itself. No parallel storage path to drift.)
 */
import { readFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { UsersService } from '../modules/users/users.service.js';
import { AppConfigService } from '../modules/config/config.service.js';
import { parseRosterCsv } from '../modules/users/roster-import.js';

/** One person to seed, however they arrived (sample list, CSV, demo cast). */
interface SeedPerson {
  email: string;
  name?: string;
  role?: 'admin' | 'member';
  /** The manager the file named, if any — reported, not applied. See below. */
  manager?: string;
}

/** A placeholder in the sample roster: a local-part plus the shape it stands for. */
interface SamplePerson {
  local: string;
  role?: 'admin' | 'member';
  /**
   * Seeded on the SECOND configured domain when there is one. A roster with
   * everybody on a single domain hides the case that actually breaks: the
   * contractor or sister-company account that has to pass the allowlist too.
   */
  secondaryDomain?: boolean;
}

/**
 * Deliberately the cast every security example uses — nobody will mistake
 * "alice" and "mallory" for real teammates, and nobody will be tempted to email
 * them. The `-int` tag on the last few mirrors the employment tag a real roster
 * carries in the local-part, which is what {@link nameFromEmail} strips and what
 * org-lines.ts keys the intern reporting line off.
 */
const SAMPLE_TEAM: SamplePerson[] = [
  { local: 'alice', role: 'admin' }, // stands in for the org's top-level admin
  { local: 'bob' },
  { local: 'carol' },
  { local: 'dave' },
  { local: 'erin' },
  { local: 'frank' },
  { local: 'grace' },
  { local: 'heidi' },
  { local: 'ivan' },
  { local: 'judy' },
  { local: 'mallory' },
  { local: 'olivia' },
  { local: 'walter', secondaryDomain: true },
  { local: 'peggy-int' },
  { local: 'sybil-int' },
  { local: 'trent-int' },
];

/**
 * Fictional roster for the DEMO dataset — obviously-fake people so a demo can
 * never be mistaken for the real team. Same allowed domain so sign-up rules
 * pass. Written to the demo container (DATA_MODE=demo), never to real data.
 * (seed-checkins.ts writes check-ins for these exact addresses — keep them in
 * step.)
 */
const DEMO_TEAM_EMAILS = [
  'ada.lovelace@napster.com',
  'alan.turing@napster.com',
  'grace.hopper@napster.com',
  'katherine.johnson@napster.com',
  'linus.torvalds@napster.com',
  'margaret.hamilton@napster.com',
  'dennis.ritchie@napster.com',
  'barbara.liskov@napster.com',
  'edsger.dijkstra@napster.com',
  'radia.perlman@napster.com',
];

/** "sybil-int@…" → "Sybil"; the "-int" suffix is an employment tag, not a name part. */
function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? email;
  return local
    .replace(/-int$/, '')
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * `--csv <path>` / `--csv=<path>`, or undefined when the flag is absent. A bare
 * `--csv` followed by another flag is a typo, not a path called "--confirm-real"
 * — treating it as one would seed the sample roster while the operator believed
 * they were loading their file.
 */
function csvPathArg(argv: string[]): string | undefined {
  const inline = argv.find((a) => a.startsWith('--csv='));
  if (inline) return inline.slice('--csv='.length) || undefined;
  const i = argv.indexOf('--csv');
  if (i < 0) return undefined;
  const next = argv[i + 1];
  if (!next || next.startsWith('--')) {
    throw new Error('--csv needs a file path, e.g. --csv ./roster.csv');
  }
  return next;
}

/**
 * The sample people are seeded on whatever domains the deployment allows, not on
 * a domain hard-coded here: `inviteUser` rejects anything off
 * `auth.allowedEmailDomains`, so a fixed "@example.com" would make this script
 * fail everywhere it's actually run. example.com is only the fallback for a
 * config with no allowlist at all (it is reserved by RFC 2606 — it can never be
 * somebody's real address).
 */
function sampleRoster(allowedDomains: string[]): SeedPerson[] {
  const primary = allowedDomains[0] ?? 'example.com';
  const secondary = allowedDomains[1] ?? primary;
  return SAMPLE_TEAM.map((p) => {
    const email = `${p.local}@${p.secondaryDomain ? secondary : primary}`;
    return { email, name: nameFromEmail(email), ...(p.role ? { role: p.role } : {}) };
  });
}

/** Read a roster CSV, printing anything the parser refused before we write. */
function rosterFromCsv(path: string): { people: SeedPerson[]; badRows: number } {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read roster CSV "${path}": ${(err as Error).message}`);
  }
  const { rows, errors } = parseRosterCsv(text);
  for (const e of errors) {
    console.error(`! line ${e.row}${e.email ? ` (${e.email})` : ''}: ${e.reason}`);
  }
  return {
    people: rows.map((r) => ({
      email: r.email,
      name: r.name?.trim() || nameFromEmail(r.email),
      ...(r.role ? { role: r.role } : {}),
      ...(r.manager ? { manager: r.manager } : {}),
    })),
    badRows: errors.length,
  };
}

async function main(): Promise<void> {
  // Argument mistakes are settled before the Nest context (and its database
  // connections) come up — nothing should be opened for a run that can't start.
  const csvPath = csvPathArg(process.argv);

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const users = app.get(UsersService);
  const config = app.get(AppConfigService);

  // The container was already selected from DATA_MODE at config load; pick the
  // matching roster and announce where we're writing so it's never a surprise.
  let roster: SeedPerson[];
  let source: string;
  let badRows = 0;
  if (csvPath) {
    ({ people: roster, badRows } = rosterFromCsv(csvPath));
    source = `CSV ${csvPath}`;
  } else if (config.isDemo) {
    roster = DEMO_TEAM_EMAILS.map((email) => ({ email, name: nameFromEmail(email) }));
    source = 'demo cast';
  } else {
    roster = sampleRoster(config.auth.allowedEmailDomains);
    source = 'built-in sample roster';
  }

  // Writing to the real container is legitimate — inviting genuine teammates is
  // the point. But it must be a decision, not the consequence of forgetting an
  // env var, so it needs the flag said out loud. Demo needs no ceremony: it's
  // dummy data in a dummy container.
  if (!config.isDemo && !process.argv.includes('--confirm-real')) {
    console.error(
      `Refusing to run: this would write ${roster.length} people (${source}) ` +
        `to the REAL container "${config.cosmosDb.dataContainerName}".\n` +
        `  If you meant demo:  pnpm seed:users:demo\n` +
        `  If you really mean real, say so:  pnpm seed:users --confirm-real\n` +
        `  To load a real team, hand it a file:  pnpm seed:users --confirm-real --csv ./roster.csv`,
    );
    await app.close();
    process.exit(1);
  }

  console.log(
    `Seeding ${config.dataMode.toUpperCase()} roster from ${source} (${roster.length}) → ` +
      `container "${config.cosmosDb.dataContainerName}"\n`,
  );

  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (const person of roster) {
    try {
      const existing = await users.findByEmail(person.email);
      if (existing) {
        skipped++;
        console.log(`= ${person.email} (already ${existing.status})`);
        continue;
      }
      const user = await users.inviteUser(person.email, { name: person.name });
      // A `role` cell is honoured here rather than dropped — an admin who wrote
      // "admin" in their file expects that person to be able to administer.
      if (person.role === 'admin') await users.setRole('seed-users-script', user.id, 'admin');
      created++;
      console.log(`+ ${person.email} → ${user.id}${person.role === 'admin' ? ' (admin)' : ''}`);
    } catch (err) {
      failed++;
      console.error(`! ${person.email}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Reporting lines are NOT set from a roster file: nothing downstream reads
  // `manager` yet. Say so rather than let an admin assume the hierarchy landed —
  // a silently-ignored column is how people end up trusting an empty org chart.
  const withManager = roster.filter((p) => p.manager).length;
  if (withManager) {
    console.log(
      `\nNote: ${withManager} row(s) named a manager. Reporting lines are not set here — ` +
        `use "pnpm org:lines" or assign them in the app (Overview → Unassigned).`,
    );
  }

  console.log(
    `\nDone — created ${created}, skipped ${skipped}, failed ${failed}` +
      `${badRows ? `, ${badRows} row(s) rejected by the parser` : ''}.`,
  );
  await app.close();
  process.exit(failed || badRows ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
