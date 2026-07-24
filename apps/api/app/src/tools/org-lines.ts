/**
 * Set the reporting lines we were actually told, and report the ones we weren't.
 *
 * This is a one-time bootstrap, not a fixture: it writes `managerId` onto real
 * user rows through the same UsersService the API uses, and then it's done. The
 * hierarchy lives in the database from that point on and is edited in the app
 * (Overview → Unassigned), not here. Nothing in the running app reads this file.
 *
 * It encodes ONLY a chain somebody confirmed out loud, and that chain is passed
 * in — never committed:
 *
 *   --top <email> → --second <email> → --third <email> → the interns
 *
 * (The interns are the people whose address carries the `-int` employment tag.)
 * Who reports to whom is as much personal data as the roster itself, so the real
 * addresses arrive on the command line, from whoever is running the bootstrap.
 * The defaults are the fictional sample people seed-users.ts creates, so a dry
 * run on a fresh dev database still demonstrates exactly what this does.
 *
 * Everyone else is deliberately left with no manager. They surface in the app as
 * Unassigned, which is the honest answer — the alternative, quietly filing them
 * under a plausible-looking parent, is exactly how a fake org chart (a manager
 * who did not work here at all) survived in this codebase for months. An unknown
 * you can see gets fixed. An unknown you can't doesn't.
 *
 * Idempotent, and safe to re-run: it only writes a line that isn't already set,
 * and never clears one an admin has since set in the app.
 *
 * Dry run (prints, writes nothing):  pnpm org:lines --top a@co --second b@co --third c@co
 * Apply:                             …same, plus --apply
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { UsersService } from '../modules/users/users.service.js';
import { AppConfigService } from '../modules/config/config.service.js';
import type { User } from '../modules/users/users.types.js';

/**
 * Fallbacks matching seed-users.ts's sample roster. Placeholders on purpose: a
 * real name here would be a real person's reporting line, checked into git.
 */
const SAMPLE_CHAIN = { top: 'alice', second: 'bob', third: 'carol' };

/** The intern tag in the local-part. An employment type — NOT a reporting line
 *  on its own; it only picks out who sits under the third link because we were
 *  told so. */
const isIntern = (email: string): boolean => /-int@/.test(email);

/** `--top <email>` / `--top=<email>`; undefined when the flag is absent. */
function flagValue(argv: string[], flag: string): string | undefined {
  const inline = argv.find((a) => a.startsWith(`${flag}=`));
  if (inline) return inline.slice(flag.length + 1);
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const users = app.get(UsersService);
  const config = app.get(AppConfigService);

  // Same reasoning as seed-users.ts: the sample people live on whichever domain
  // this deployment allows, so the defaults have to be built, not hard-coded.
  const domain = config.auth.allowedEmailDomains[0] ?? 'example.com';
  const TOP = (flagValue(process.argv, '--top') ?? `${SAMPLE_CHAIN.top}@${domain}`).toLowerCase();
  const SECOND = (
    flagValue(process.argv, '--second') ?? `${SAMPLE_CHAIN.second}@${domain}`
  ).toLowerCase();
  const THIRD = (
    flagValue(process.argv, '--third') ?? `${SAMPLE_CHAIN.third}@${domain}`
  ).toLowerCase();

  const all: User[] = await users.listForAdmin();
  const byEmail = new Map(all.map((u) => [u.email.toLowerCase(), u]));

  console.log(
    `${apply ? 'APPLYING' : 'DRY RUN (nothing will be written)'} — ` +
      `${config.dataMode.toUpperCase()} container "${config.cosmosDb.dataContainerName}"\n` +
      `Chain: ${TOP} → ${SECOND} → ${THIRD} → interns\n`,
  );

  const top = byEmail.get(TOP);
  const second = byEmail.get(SECOND);
  const third = byEmail.get(THIRD);
  const missing = [
    [TOP, top],
    [SECOND, second],
    [THIRD, third],
  ].filter(([, u]) => !u);
  if (missing.length) {
    console.error(
      `Cannot bootstrap — not on the roster: ${missing.map(([e]) => e).join(', ')}\n` +
        `Seed them first, or name the real chain: --top a@co --second b@co --third c@co`,
    );
    await app.close();
    process.exit(1);
  }

  // The lines we were actually told. Everything else stays unset on purpose.
  const lines: { user: User; manager: User; why: string }[] = [
    { user: second!, manager: top!, why: `${SECOND} → ${TOP}` },
    { user: third!, manager: second!, why: `${THIRD} → ${SECOND}` },
  ];
  for (const u of all) {
    if (!isIntern(u.email)) continue;
    if (u.id === third!.id) continue; // an intern who is also the manager of interns
    lines.push({ user: u, manager: third!, why: `${u.email} (intern) → ${THIRD}` });
  }

  let set = 0;
  let already = 0;
  for (const { user, manager, why } of lines) {
    if (user.managerId === manager.id) {
      already++;
      console.log(`= ${why} (already set)`);
      continue;
    }
    if (user.managerId) {
      // Somebody has since said otherwise in the app. They win — this script is
      // a bootstrap for the unknown, not an authority that overrules a human.
      already++;
      console.log(`~ ${why} — SKIPPED, already reports to someone else`);
      continue;
    }
    if (apply) await users.setManager(user.id, manager.id);
    set++;
    console.log(`${apply ? '+' : '·'} ${why}`);
  }

  // The honest remainder. This number is the point of the whole exercise.
  const named = new Set(lines.map((l) => l.user.id));
  const unplaced = all.filter(
    (u) => u.id !== top!.id && !named.has(u.id) && !u.managerId && u.status !== 'deactivated',
  );

  console.log(
    `\n${apply ? 'Set' : 'Would set'} ${set} line(s), ${already} already in place.\n` +
      `${unplaced.length} people have no manager and nobody has told us where they go:`,
  );
  for (const u of unplaced) console.log(`   ? ${u.email}`);
  console.log(
    `\nThese are NOT guessed. They show as "Unassigned" in Overview, where an admin\n` +
      `can place them — that's the fix, and it's meant to be visible.`,
  );
  if (!apply) console.log(`\nRe-run with --apply to write these lines.`);

  await app.close();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
