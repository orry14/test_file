import { Injectable } from '@nestjs/common';
import type { Checkin, TaskSuggestion, Twin, TwinMessage } from './twin.types.js';

/**
 * Default in-memory implementation of the twin-domain repository contract
 * (twin rows, conversation turns, check-ins, task suggestions). Production
 * overrides this with `PostgresTwinRepository` — house pattern.
 */
@Injectable()
export class TwinRepository {
  private readonly twins = new Map<string, Twin>();
  private readonly messages = new Map<string, TwinMessage>();
  private readonly checkins = new Map<string, Checkin>();
  private readonly suggestions = new Map<string, TaskSuggestion>();

  // ── twin ────────────────────────────────────────────────────────────────
  async getTwin(id: string): Promise<Twin | null> {
    return this.twins.get(id) ?? null;
  }

  async upsertTwin(twin: Twin): Promise<Twin> {
    this.twins.set(twin.id, twin);
    return twin;
  }

  // ── messages ────────────────────────────────────────────────────────────
  async addMessage(message: TwinMessage): Promise<TwinMessage> {
    this.messages.set(message.id, message);
    return message;
  }

  async listMessages(pkKey: string, after?: string, limit = 100): Promise<TwinMessage[]> {
    return [...this.messages.values()]
      .filter((m) => m.pkKey === pkKey)
      .filter((m) => !after || m.createdAt > after)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(-limit);
  }

  // ── check-ins ───────────────────────────────────────────────────────────
  async getCheckin(id: string): Promise<Checkin | null> {
    return this.checkins.get(id) ?? null;
  }

  async upsertCheckin(checkin: Checkin): Promise<Checkin> {
    this.checkins.set(checkin.id, checkin);
    return checkin;
  }

  async listCheckins(q: { memberId?: string; date?: string }): Promise<Checkin[]> {
    return [...this.checkins.values()]
      .filter((c) => !q.memberId || c.memberId === q.memberId)
      .filter((c) => !q.date || c.date === q.date)
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  // ── suggestions ─────────────────────────────────────────────────────────
  async getSuggestion(id: string): Promise<TaskSuggestion | null> {
    return this.suggestions.get(id) ?? null;
  }

  async upsertSuggestion(s: TaskSuggestion): Promise<TaskSuggestion> {
    this.suggestions.set(s.id, s);
    return s;
  }

  async listSuggestions(
    memberId: string,
    state?: TaskSuggestion['state'],
  ): Promise<TaskSuggestion[]> {
    return [...this.suggestions.values()]
      .filter((s) => s.memberId === memberId)
      .filter((s) => !state || s.state === state)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Dismissal memory — has this content already been added or dismissed? */
  async findResolvedByHash(memberId: string, contentHash: string): Promise<TaskSuggestion | null> {
    return (
      [...this.suggestions.values()].find(
        (s) => s.memberId === memberId && s.contentHash === contentHash && s.state !== 'pending',
      ) ?? null
    );
  }
}
