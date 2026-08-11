import { Injectable } from '@nestjs/common';
import type { Team } from './teams.types.js';

/**
 * Default in-memory implementation of the teams repository contract.
 * Production overrides this provider with the Postgres-backed
 * `PostgresTeamsRepository` (see teams.module.ts) — same factory pattern as
 * UsersRepository.
 *
 * The contract is async even in-memory so the DB-backed implementation drops
 * in without callers branching on storage type.
 */
@Injectable()
export class TeamsRepository {
  private readonly byId = new Map<string, Team>();

  async findById(id: string): Promise<Team | null> {
    return this.byId.get(id) ?? null;
  }

  async create(team: Team): Promise<Team> {
    this.byId.set(team.id, team);
    return team;
  }

  async update(id: string, patch: Partial<Team>): Promise<Team | null> {
    const existing = this.byId.get(id);
    if (!existing) return null;
    const updated: Team = { ...existing, ...patch, id: existing.id };
    this.byId.set(id, updated);
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    return this.byId.delete(id);
  }

  /** Every team, name-ordered — the admin listing. */
  async listAll(): Promise<Team[]> {
    return [...this.byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Teams the user belongs to (any role), name-ordered — the member listing. */
  async listForUser(userId: string): Promise<Team[]> {
    return (await this.listAll()).filter((t) => t.members.some((m) => m.userId === userId));
  }

  /** Case-insensitive name lookup — backs the duplicate-name guard on create/rename. */
  async findByName(name: string): Promise<Team | null> {
    const needle = name.trim().toLowerCase();
    return [...this.byId.values()].find((t) => t.name.trim().toLowerCase() === needle) ?? null;
  }
}
