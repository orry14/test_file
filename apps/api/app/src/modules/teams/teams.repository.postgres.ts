import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { TeamsRepository } from './teams.repository.js';
import type { Team } from './teams.types.js';

/**
 * Postgres-backed teams repository.
 *
 *   id/pk = teamId (self-partition — `findById` is a cheap point read)
 *   type  = 'team'
 */
@Injectable()
export class PostgresTeamsRepository extends TeamsRepository {
  constructor(private readonly base: PostgresBaseRepository) {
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
    return this.base.queryDocs<Team>(`type = $1`, [DOC_TYPE.TEAM], {
      orderBy: `doc->>'name'`,
    });
  }

  override async listForUser(userId: string): Promise<Team[]> {
    // JSONB containment: does the members array contain an element with this
    // userId? `@>` matches regardless of the member's other fields (role, …),
    // the Postgres analogue of Cosmos's partial-object ARRAY_CONTAINS.
    return this.base.queryDocs<Team>(
      `type = $1 AND doc->'members' @> $2::jsonb`,
      [DOC_TYPE.TEAM, JSON.stringify([{ userId }])],
      { orderBy: `doc->>'name'` },
    );
  }

  override async findByName(name: string): Promise<Team | null> {
    const rows = await this.base.queryDocs<Team>(
      `type = $1 AND lower(doc->>'name') = $2`,
      [DOC_TYPE.TEAM, name.trim().toLowerCase()],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }
}
