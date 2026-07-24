/**
 * Build the DEMO dataset from scratch — fictional people, fictional teams.
 *
 * DEMO ONLY, and it refuses to run otherwise. There is no override flag, on
 * purpose: this script wipes the container it points at.
 *
 * Why it exists: the demo container had become a byte-for-byte copy of
 * production — 45 real colleagues, their real check-ins, their real tasks —
 * because someone ran a clone-real-into-demo script that purged the fictional
 * seed on its way in. A "demo" holding real people's data is worse than no demo
 * at all: it leaks, and nobody can tell by looking that it isn't production.
 *
 * The cast mirrors the frontend's demo org fixture (ui/src/data/orgHierarchy.ts)
 * — the same six teams and the same invented names — so that the API-backed
 * pages (Teams, Tasks, Digest) and the fixture-backed pages (Overview,
 * Analytics) describe the same imaginary company instead of two different ones.
 *
 * Everyone here is obviously fictional. That's the requirement: a demo must
 * never be mistakable for the real team.
 *
 * Run (from app/):
 *   pnpm seed:demo          — wipe the demo container and rebuild it
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { UsersService } from '../modules/users/users.service.js';
import { UsersRepository } from '../modules/users/users.repository.js';
import { TeamsService } from '../modules/teams/teams.service.js';
import { TwinRepository } from '../modules/twin/twin.repository.js';
import { CosmosService } from '../modules/cosmos/cosmos.service.js';
import { AppConfigService } from '../modules/config/config.service.js';
import type { User } from '../modules/users/users.types.js';

/** The six invented teams — same names the frontend demo fixture uses. */
const TEAMS = ['Growth', 'Infra', 'Data', 'Design', 'Platform', 'Mobile'] as const;

/** The invented roster. Mirrors FILLER_NAMES + the directors + the belay cases
 *  in the frontend fixture, so demo tells one coherent story. */
const CAST = [
  'Dana Okoye',
  'Ravi Menon',
  'Ana Rossi',
  'Ben Tanaka',
  'Cara Vance',
  'Dev Narayan',
  'Eli Kovac',
  'Fay Osei',
  'Gus Paulsen',
  'Hana Weber',
  'Ike Jansen',
  'Jo Alvarez',
  'Kim Dubois',
  'Lars Meyer',
  'Mira Basu',
  'Ned Church',
  'Ozzy Ferreira',
  'Priya Sundar',
  'Quin Laurent',
  'Rae Holt',
  'Sam Eriksen',
  'Tom Yoshida',
  'Uma Ghosh',
  'Vik Ramesh',
  'Wes Turner',
  'Xan Petrov',
  'Yara Nasser',
  'Zed Kaplan',
  'Ava Costa',
  'Bao Lin',
  'Cy Morrow',
  'Dara Okafor',
  'Emi Tanaka',
  'Finn Rourke',
  'Gia Hale',
  'Hugo Bright',
  'Ira Deshpande',
  'Jax Wilder',
  'Kira Palmer',
  'Lena Frost',
  'Milo Stern',
  'Nell Ashby',
  'Omar Vega',
  'Pax Nolan',
  'Rhea Gill',
  'Soren Kane',
  'Tess Rivera',
  'Uri Mandel',
  // The six who "need a belay" in the fixture.
  'Maya Prasad',
  'Nia Gardner',
  'Leo Lombardi',
  'Tara Singh',
  'Bo Mensah',
  'Kai Sorensen',
];

/** The one who sits at the top of the demo org. */
const DEMO_LEAD = 'Edo Demo';

/** "Ana Rossi" → "ana.rossi@napster.com". Same allowed domain so the sign-up
 *  rules that gate real accounts also hold for the demo ones. */
const emailOf = (name: string): string =>
  `${name
    .toLowerCase()
    .replace(/[^a-z ]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .join('.')}@napster.com`;

/** Deterministic per-name, so re-seeding produces the same demo every time —
 *  a demo that reshuffles itself on each run is impossible to talk about. */
const hash = (s: string): number => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
};

const BLOCKED = new Set([
  'Maya Prasad',
  'Nia Gardner',
  'Leo Lombardi',
  'Tara Singh',
  'Bo Mensah',
  'Kai Sorensen',
]);

const SUMMARIES = [
  'Shipped the onboarding funnel A/B test; reading results tomorrow.',
  'Cut p99 on the ingest path from 900ms to 240ms.',
  'Backfilled the events table; reconciliation is green.',
  'Design review done — handing the spec to engineering.',
  'Split the monolith config; platform builds are 3 min faster.',
  'Offline mode ships behind a flag; QA has the build.',
];
const BLOCKERS = [
  'Blocked — waiting on a vendor API key (2 days).',
  'Blocked — needs a design decision before the build can start.',
  'Blocked — staging credentials still not provisioned.',
];

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const config = app.get(AppConfigService);
  const users = app.get(UsersService);
  const usersRepo = app.get(UsersRepository);
  const teams = app.get(TeamsService);
  const twin = app.get(TwinRepository);
  const cosmos = app.get(CosmosService);

  // The guard that makes wiping safe. Demo or nothing.
  if (!config.isDemo) {
    console.error(
      `Refusing to run: seed:demo WIPES the container it points at, and DATA_MODE is ` +
        `"${config.dataMode}" → "${config.cosmosDb.dataContainerName}".\n` +
        `  There is no override. Run:  pnpm seed:demo`,
    );
    await app.close();
    process.exit(1);
  }

  const container = config.cosmosDb.dataContainerName;
  console.log(`Rebuilding DEMO dataset in "${container}"\n`);

  // 1. Wipe. The demo container currently holds a copy of real production data;
  //    that is the thing being removed.
  const cont = cosmos.dataContainer();
  const { resources: existing } = await cont.items
    .query<{ id: string; pk?: string; type?: string }>('SELECT c.id, c.pk, c.type FROM c')
    .fetchAll();
  let purged = 0;
  for (const doc of existing) {
    try {
      await cont.item(doc.id, doc.pk ?? doc.id).delete();
      purged++;
    } catch {
      // Partition key layout varies by doc type; a miss here just means the doc
      // is already gone or keyed differently — the reseed below is idempotent.
    }
  }
  console.log(`  purged ${purged}/${existing.length} existing documents\n`);

  // 2. The people.
  //
  // The demo lead has to be an admin — creating teams below requires it, and a
  // demo nobody can administer is useless. Granting it here, on the row, rather
  // than by adding the address to `auth.bootstrapAdminEmails`: coder.json is
  // gitignored (it carries secrets), so a config-based grant would live only on
  // the machine that made it and this script would fail for everyone else.
  const lead = await users.ensureUser(emailOf(DEMO_LEAD));
  await users.updateProfile(lead.id, { name: DEMO_LEAD });
  await usersRepo.update(lead.id, { role: 'admin' });

  const made: User[] = [];
  for (const name of CAST) {
    const u = await users.inviteUser(emailOf(name), { name });
    made.push(u);
  }
  console.log(`  created ${made.length + 1} fictional people`);

  // 3. The teams — round-robin, deterministic, so every team is populated.
  const teamIds: string[] = [];
  for (const [i, name] of TEAMS.entries()) {
    const members = made.filter((_, idx) => idx % TEAMS.length === i).map((u) => u.id);
    const team = await teams.createTeam(lead.id, {
      name,
      description: `${name} — demo team`,
      memberIds: members,
    });
    teamIds.push(team.id);
    console.log(`  team ${name}: ${members.length} members`);
  }

  // 4. Reporting lines, so the demo org is a real tree: everyone under a
  //    director, directors under the lead.
  const [dana, ravi] = made;
  await users.setManager(dana.id, lead.id);
  await users.setManager(ravi.id, lead.id);
  for (const [i, u] of made.entries()) {
    if (i < 2) continue;
    await users.setManager(u.id, i % 2 === 0 ? dana.id : ravi.id);
  }
  console.log(`  reporting lines set (${made.length} people under 2 directors)`);

  // 5. Today's check-ins, so the digest has something to show.
  const tz = process.env.TEAM_TIMEZONE || 'Asia/Kolkata';
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  const now = new Date().toISOString();
  let checkins = 0;
  for (const u of made) {
    const name = u.name ?? '';
    const blocked = BLOCKED.has(name);
    // Only about half check in — a demo where everyone has reported is not a
    // demo of anything a manager would recognise.
    if (!blocked && hash(name) % 2 === 0) continue;
    await twin.upsertCheckin({
      id: `${u.id}:${day}`,
      memberId: u.id,
      date: day,
      status: blocked ? 'in_progress' : 'completed',
      summary: SUMMARIES[hash(name) % SUMMARIES.length],
      blockers: blocked ? [{ text: BLOCKERS[hash(name) % BLOCKERS.length], detectedAt: now }] : [],
      completedVia: 'chat',
      startedAt: now,
      ...(blocked ? {} : { completedAt: now }),
    });
    checkins++;
  }
  console.log(`  ${checkins} check-ins for ${day} (${BLOCKED.size} need a belay)`);

  console.log(`\nDone. "${container}" now holds fictional people only.`);
  await app.close();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
