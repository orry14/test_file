import { beforeEach, describe, expect, it } from '@jest/globals';
import { InvitesRepository } from './invites.repository.js';
import { MembershipsRepository } from './memberships.repository.js';
import { OrgsRepository } from './orgs.repository.js';
import { OrgsService } from './orgs.service.js';
import type { TokenService } from '../auth/token.service.js';
import type { Org } from './orgs.types.js';

const ACME = 'aaaaaaaa-0000-0000-0000-000000000001';

const org = (id: string): Org => ({
  id,
  slug: 'acme',
  name: 'Acme',
  autoJoinDomains: [],
  timezone: 'UTC',
  plan: 'free',
  seatLimit: 25,
  createdBy: 'creator',
  createdAt: new Date().toISOString(),
});

/**
 * The sharing knobs replaced ROPETEAM_SHARE_FULL_DETAIL as real per-org
 * config. Tier 2 implies Tier 1½: a client must never be handed
 * {workDetail: false, transcriptSync: true} — the write path keeps the
 * pair consistent in both directions.
 */
describe('org sharing knobs', () => {
  let repo: OrgsRepository;
  let service: OrgsService;

  beforeEach(async () => {
    repo = new OrgsRepository();
    service = new OrgsService(
      repo,
      new MembershipsRepository(),
      {} as TokenService,
      new InvitesRepository(),
    );
    await repo.create(org(ACME));
  });

  it('both default off', async () => {
    const stored = await repo.findById(ACME);
    expect(stored?.workDetail).toBeUndefined();
    expect(stored?.transcriptSync).toBeUndefined();
  });

  it('turning transcripts on brings work detail with it', async () => {
    const updated = await service.updateCurrentOrg(ACME, { transcriptSync: true });
    expect(updated.transcriptSync).toBe(true);
    expect(updated.workDetail).toBe(true);
  });

  it('turning work detail off takes transcripts too', async () => {
    await service.updateCurrentOrg(ACME, { transcriptSync: true });
    const updated = await service.updateCurrentOrg(ACME, { workDetail: false });
    expect(updated.workDetail).toBe(false);
    expect(updated.transcriptSync).toBe(false);
  });

  it('work detail alone leaves transcripts off', async () => {
    const updated = await service.updateCurrentOrg(ACME, { workDetail: true });
    expect(updated.workDetail).toBe(true);
    expect(updated.transcriptSync ?? false).toBe(false);
  });

  it('a contradictory patch fails closed — the explicit off wins', async () => {
    // A full-state client can echo a stale transcriptSync:true beside the
    // workDetail:false a human just clicked; revocation must still revoke.
    await service.updateCurrentOrg(ACME, { transcriptSync: true });
    const updated = await service.updateCurrentOrg(ACME, {
      workDetail: false,
      transcriptSync: true,
    });
    expect(updated.workDetail).toBe(false);
    expect(updated.transcriptSync).toBe(false);
  });

  it('an unrelated patch leaves the knobs alone', async () => {
    await service.updateCurrentOrg(ACME, { transcriptSync: true });
    const updated = await service.updateCurrentOrg(ACME, { name: 'Acme Corp' });
    expect(updated.transcriptSync).toBe(true);
    expect(updated.workDetail).toBe(true);
  });
});

/**
 * A brand-new org has transcript sync on so chat, work detail and the team feed
 * work without an admin hunting for a toggle. transcriptSync implies workDetail.
 */
describe('createOrg defaults', () => {
  it('turns transcript sync (and work detail) on from creation', async () => {
    const repo = new OrgsRepository();
    const service = new OrgsService(
      repo,
      new MembershipsRepository(),
      { issueOrgToken: async () => 'token' } as unknown as TokenService,
      new InvitesRepository(),
    );

    const { org: created } = await service.createOrg(
      { id: 'owner', email: 'owner@acme.com' },
      { name: 'Acme' },
    );

    expect(created.transcriptSync).toBe(true);
    expect(created.workDetail).toBe(true);
    const stored = await repo.findById(created.id);
    expect(stored?.transcriptSync).toBe(true);
    expect(stored?.workDetail).toBe(true);
  });
});
