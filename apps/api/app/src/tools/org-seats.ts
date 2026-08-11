/**
 * Report and set seat limits, for any org.
 *
 *   pnpm org:seats                              # every org, usage vs limit
 *   pnpm org:seats -- --slug napster            # one org, with the breakdown
 *   pnpm org:seats -- --slug napster --set 60   # writes
 *
 * Seat limits are not self-serve: an org admin raising their own ceiling makes
 * the limit decorative. So the write lives here, on the operator side, where it
 * needs deploy access rather than an admin session.
 *
 * The counting is `seatUsage` — the same function the API enforces with — so
 * this report can never drift from what the invite paths actually do. If this
 * says 34/60, an invite for 27 more people fails, and it fails with the same
 * arithmetic printed here.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { InvitesRepository } from '../modules/orgs/invites.repository.js';
import { MembershipsRepository } from '../modules/orgs/memberships.repository.js';
import { OrgsRepository } from '../modules/orgs/orgs.repository.js';
import { seatUsage, type SeatUsage } from '../modules/orgs/seats.js';
import type { Org } from '../modules/orgs/orgs.types.js';

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function usageFor(
  org: Org,
  memberships: MembershipsRepository,
  invites: InvitesRepository,
): Promise<SeatUsage> {
  // Both repositories are tenant-filtered inside PostgresBaseRepository, so
  // they need a scope even here — `currentOrgId()` throws without one.
  return runInOrg({ orgId: org.id, userId: 'system', role: 'owner' }, async () =>
    seatUsage(
      await memberships.listForOrg(org.id),
      await invites.listPendingForOrg(org.id),
      org.seatLimit,
    ),
  );
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const slug = flag(argv, '--slug')?.trim().toLowerCase();
  const setRaw = flag(argv, '--set');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });

  try {
    const orgs = app.get(OrgsRepository);
    const memberships = app.get(MembershipsRepository);
    const invites = app.get(InvitesRepository);

    if (setRaw !== undefined && !slug) {
      console.error('--set needs --slug: refusing to change every org at once.');
      process.exit(1);
    }

    const targets = slug ? [await orgs.findBySlug(slug)] : await orgs.listAll();
    if (slug && !targets[0]) {
      console.error(`No org with slug "${slug}".`);
      process.exit(1);
    }

    for (const org of targets as Org[]) {
      const usage = await usageFor(org, memberships, invites);
      const over = usage.used > usage.limit ? '  ← OVER LIMIT' : '';
      console.log(
        `\n${org.name} (${org.slug})  ${usage.used}/${usage.limit} seats${over}\n` +
          `  active            ${usage.active}\n` +
          `  on roster         ${usage.invited}   (invited, not yet signed in)\n` +
          `  invites out       ${usage.pending}   (no roster row behind them)`,
      );
    }

    if (setRaw === undefined) return;

    const next = Number(setRaw);
    if (!Number.isInteger(next) || next < 1) {
      console.error(`"${setRaw}" is not a seat count. Pass a whole number of 1 or more.`);
      process.exit(1);
    }
    const org = targets[0] as Org;
    const usage = await usageFor(org, memberships, invites);
    if (next < usage.used) {
      // Allowed — an operator winding a limit down after a customer downgrades
      // is legitimate, and nobody is kicked out. But say plainly what it does:
      // the org is over its limit from this moment and every invite door shuts.
      console.log(
        `\nNote: ${org.name} is using ${usage.used} seats. Setting ${next} leaves it over ` +
          `its limit — nobody loses access, but no one new can be added until it drops.`,
      );
    }
    await orgs.update(org.id, { seatLimit: next });
    console.log(`\n${org.name}: seat limit ${usage.limit} → ${next}\n`);
  } finally {
    await app.close();
  }
}

void main();
