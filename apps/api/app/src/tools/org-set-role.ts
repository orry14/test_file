/**
 * Read or change a member's role in any org, from the operator side.
 *
 *   pnpm org:role -- --slug scaleus --email abhi@bmuse.com            # read only
 *   pnpm org:role -- --slug scaleus --email abhi@bmuse.com --role admin --apply
 *
 * Role changes are normally an admin action inside a tenant, but an operator
 * sometimes has to promote someone before any admin exists — or fix one from the
 * outside. This writes through `OrgsService.setMemberRole`, the same path the API
 * uses, so every guard (owner-only promotions, last-owner protection) and the
 * `tokenVersion` bump that makes the change take effect on the next request all
 * apply exactly as they do in the product. Without `--apply` it only reports.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { runInOrg } from '../common/context/org-context.js';
import { OrgsRepository } from '../modules/orgs/orgs.repository.js';
import { MembershipsRepository } from '../modules/orgs/memberships.repository.js';
import { UsersRepository } from '../modules/users/users.repository.js';
import { OrgsService } from '../modules/orgs/orgs.service.js';
import type { OrgRole } from '../modules/orgs/orgs.types.js';

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

const ROLES: readonly OrgRole[] = ['owner', 'admin', 'member'];

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const slug = flag(argv, '--slug')?.trim().toLowerCase();
  const email = flag(argv, '--email')?.trim().toLowerCase();
  const roleRaw = flag(argv, '--role')?.trim().toLowerCase();
  const apply = argv.includes('--apply');

  if (!slug || !email) {
    console.error(
      'Usage: --slug <org-slug> --email <address> [--role owner|admin|member] [--apply]',
    );
    process.exit(1);
  }
  if (apply && !roleRaw) {
    console.error('--apply needs --role: nothing to change.');
    process.exit(1);
  }
  if (roleRaw && !ROLES.includes(roleRaw as OrgRole)) {
    console.error(`"${roleRaw}" is not a role. Use one of: ${ROLES.join(', ')}.`);
    process.exit(1);
  }
  const role = roleRaw as OrgRole | undefined;

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const orgs = app.get(OrgsRepository);
    const memberships = app.get(MembershipsRepository);
    const users = app.get(UsersRepository);
    const orgsService = app.get(OrgsService);

    const org = await orgs.findBySlug(slug);
    if (!org) {
      console.error(`No org with slug "${slug}".`);
      process.exit(1);
    }
    const user = await users.findByEmail(email);
    if (!user) {
      console.error(`No user with email "${email}".`);
      process.exit(1);
    }

    // Memberships are tenant-scoped, so every read and the write both run inside
    // the org's scope — currentOrgId() throws otherwise.
    const scope = { orgId: org.id, userId: 'system', role: 'owner' as OrgRole };
    const current = await runInOrg(scope, () => memberships.findByOrgAndUser(org.id, user.id));

    console.log(`\nOrg   ${org.name} (${org.slug})  id=${org.id}`);
    console.log(`User  ${user.email}  id=${user.id}`);
    if (!current) {
      console.log(`\n${user.email} is NOT a member of ${org.name}. This tool only changes an`);
      console.log("existing member's role — add them to the org first, then set the role.");
      return;
    }
    console.log(
      `Role  ${current.role}   status=${current.status}   tokenVersion=${current.tokenVersion}`,
    );

    if (!apply || !role) {
      if (role)
        console.log(`\nWould set role ${current.role} → ${role}. Re-run with --apply to write.`);
      else console.log('\nRead-only. Pass --role <role> --apply to change it.');
      return;
    }

    const updated = await runInOrg(scope, () =>
      orgsService.setMemberRole(org.id, { id: 'system', role: 'owner' }, user.id, role),
    );
    console.log(
      `\n${user.email} in ${org.name}: role ${current.role} → ${updated.role}` +
        `  (tokenVersion ${current.tokenVersion} → ${updated.tokenVersion})\n`,
    );
  } finally {
    await app.close();
  }
}

void main();
