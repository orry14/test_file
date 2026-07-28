import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { runInOrg } from '../../common/context/org-context.js';
import { InvitesRepository } from '../orgs/invites.repository.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { seatUsage, type SeatUsage } from '../orgs/seats.js';
import type { Org } from '../orgs/orgs.types.js';

export interface PlatformOrgRow {
  id: string;
  name: string;
  slug: string;
  seats: SeatUsage;
}

/**
 * The platform-operator surface: seat limits, across every org.
 *
 * Why this can exist without cutting into the tenancy model — ORG is a GLOBAL
 * doc type (see PostgresOrgsRepository): an org record cannot live inside its
 * own tenant, so reading or writing one needs no ambient scope and crosses no
 * boundary. Changing `seatLimit` touches the sign on the door, never what is
 * behind it.
 *
 * The seat *counts* are the part that genuinely reaches into each tenant, so
 * they are taken under an explicit `runInOrg` per org — the same way the seed
 * and purge tools do it — and they are counts only. No name, no address, and
 * nothing about anyone's work leaves a tenant through here.
 */
@Injectable()
export class PlatformService {
  private readonly logger = new Logger(PlatformService.name);

  constructor(
    private readonly orgs: OrgsRepository,
    private readonly memberships: MembershipsRepository,
    private readonly invites: InvitesRepository,
  ) {}

  private async usageFor(org: Org): Promise<SeatUsage> {
    return runInOrg({ orgId: org.id, userId: 'platform', role: 'owner' }, async () =>
      seatUsage(
        await this.memberships.listForOrg(org.id),
        await this.invites.listPendingForOrg(org.id),
        org.seatLimit,
      ),
    );
  }

  async listOrgs(): Promise<PlatformOrgRow[]> {
    const rows: PlatformOrgRow[] = [];
    for (const org of await this.orgs.listAll()) {
      rows.push({
        id: org.id,
        name: org.name,
        slug: org.slug,
        seats: await this.usageFor(org),
      });
    }
    return rows;
  }

  async setSeatLimit(
    orgId: string,
    seatLimit: number,
    actorEmail: string,
  ): Promise<PlatformOrgRow> {
    const org = await this.orgs.findById(orgId);
    if (!org) throw new NotFoundException('Organization not found.');

    const before = org.seatLimit;
    await this.orgs.update(org.id, { seatLimit });
    // Audited unconditionally: this is the one write in the product that a
    // customer's own owner cannot make or see, so the log is the only record
    // that it happened at all.
    this.logger.log(`Seat limit for ${org.slug} changed ${before} → ${seatLimit} by ${actorEmail}`);

    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      seats: await this.usageFor({ ...org, seatLimit }),
    };
  }
}
