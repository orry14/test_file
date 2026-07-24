import { Injectable } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { TeamsRepository } from './teams.repository.js';
import type { Team } from './teams.types.js';

/**
 * Cosmos-backed teams repository.
 *
 *   id   = teamId (uuid minted by TeamsService.createTeam)
 *   pk   = teamId (self-partition — `findById` is a cheap point read)
 *   type = 'team'
 *
 * Listings are cross-partition queries scoped by `type` — same trade-off as
 * users: team count is tiny, point reads are the hot path.
 */
@Injectable()
export class CosmosTeamsRepository extends TeamsRepository {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  override async findById(id: string): Promise<Team | null> {
    return this.base.pointRead<Team>(DOC_TYPE.TEAM, id, id);
  }

  override async create(team: Team): Promise<Team> {
    return this.base.upsert(DOC_TYPE.TEAM, team.id, team);
  }

  override async update(id: string, patch: Partial<Team>): Promise<Team | null> {
    const existing = await this.findById(id);
    if (!existing) return null;
    const merged: Team = { ...existing, ...patch, id: existing.id };
    return this.base.upsert(DOC_TYPE.TEAM, id, merged);
  }

  override async delete(id: string): Promise<boolean> {
    return this.base.pointDelete(id, id);
  }

  override async listAll(): Promise<Team[]> {
    return this.base.query<Team>(
      DOC_TYPE.TEAM,
      'SELECT * FROM c WHERE c.type = @docType ORDER BY c.name',
    );
  }

  override async listForUser(userId: string): Promise<Team[]> {
    // Partial-object ARRAY_CONTAINS matches memberships regardless of role.
    return this.base.query<Team>(
      DOC_TYPE.TEAM,
      'SELECT * FROM c WHERE c.type = @docType AND ' +
        'ARRAY_CONTAINS(c.members, { "userId": @userId }, true) ORDER BY c.name',
      [{ name: '@userId', value: userId }],
    );
  }

  override async findByName(name: string): Promise<Team | null> {
    const rows = await this.base.query<Team>(
      DOC_TYPE.TEAM,
      'SELECT * FROM c WHERE c.type = @docType AND LOWER(c.name) = @name',
      [{ name: '@name', value: name.trim().toLowerCase() }],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }
}
