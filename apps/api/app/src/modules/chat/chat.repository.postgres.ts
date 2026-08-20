import type { ProjectAccessStatus } from '@ropeteam/contracts';
import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { ChatRepository } from './chat.repository.js';
import type {
  ChannelProject,
  ChatMessage,
  ChatReaction,
  ChatThread,
  ChatThreadMember,
} from './chat.types.js';

/**
 * Postgres-backed chat repository.
 *
 *   id   = messageId (uuid)
 *   pk   = threadKey (a whole conversation shares a partition key)
 *   type = 'chat_message'
 */
@Injectable()
export class PostgresChatRepository extends ChatRepository {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  override async create(message: ChatMessage): Promise<ChatMessage> {
    // The text doubles as the search sidecar's input; the upsert strips the
    // transient property before the row is stored.
    return this.base.upsert(DOC_TYPE.CHAT_MESSAGE, message.threadKey, {
      ...message,
      searchText: message.text,
    });
  }

  override async listChannelProjects(): Promise<ChannelProject[]> {
    // Paged to completion like the ropeteam twin: queryDocs caps at 1000
    // unordered rows, and a truncated list makes rooms flap between polls.
    const out: ChannelProject[] = [];
    for (let offset = 0; ; offset += 1000) {
      const page = await this.base.queryDocs<ChannelProject>(`type = $1`, [DOC_TYPE.ROPE_PROJECT], {
        orderBy: 'id',
        offset,
        limit: 1000,
      });
      out.push(
        ...page.map((d) => ({
          key: d.key,
          name: d.name,
          members: d.members ?? [],
          aliases: d.aliases ?? [],
        })),
      );
      if (page.length < 1000) break;
    }
    return out;
  }

  override async findChannelProject(projectKey: string): Promise<ChannelProject | null> {
    // A manifest rename upgrades the canonical key in place; rooms minted
    // under the old key keep resolving through the aliases it leaves behind.
    const docs = await this.base.queryDocs<ChannelProject>(
      `type = $1 AND (doc->>'key' = $2 OR doc->'aliases' @> to_jsonb($2::text))`,
      [DOC_TYPE.ROPE_PROJECT, projectKey],
      { limit: 1 },
    );
    const d = docs[0];
    return d
      ? { key: d.key, name: d.name, members: d.members ?? [], aliases: d.aliases ?? [] }
      : null;
  }

  /**
   * This member's Collab grant for this project, or null if they were never
   * invited. The channel door uses it to tell a NATIVE project member apart
   * from a collaborator who joined the derived roster by syncing work — a grant
   * opens the project's docs and must not open the team's room.
   *
   * Keyed exactly as ProjectAccessService writes it (`${projectKey}:${memberId}`),
   * and org-scoped by the base repository like every other read here.
   */
  override async findProjectAccessStatus(
    projectKey: string,
    memberId: string,
  ): Promise<ProjectAccessStatus | null> {
    const docs = await this.base.queryDocs<{ status: ProjectAccessStatus }>(
      `type = $1 AND doc->>'projectKey' = $2 AND doc->>'memberId' = $3`,
      [DOC_TYPE.ROPE_PROJECT_ACCESS, projectKey, memberId],
      { limit: 1 },
    );
    return docs[0]?.status ?? null;
  }

  override async deleteThreadCascade(threadKey: string): Promise<void> {
    // Messages, reactions and the header share pk = threadKey; memberships
    // are user-partitioned, so those are found by field and deleted per user.
    for (const type of [DOC_TYPE.CHAT_MESSAGE, DOC_TYPE.CHAT_REACTION]) {
      // Drain past the query page cap — one page per pass until empty, since
      // each pass deletes what it fetched.
      for (;;) {
        const rows = await this.base.queryDocs<{ id: string }>(`type = $1 AND pk = $2`, [
          type,
          threadKey,
        ]);
        for (const row of rows) await this.base.pointDelete(type, row.id, threadKey);
        if (rows.length < 1000) break;
      }
    }
    await this.base.pointDelete(DOC_TYPE.CHAT_THREAD, threadKey, threadKey);
    const members = await this.base.queryDocs<ChatThreadMember>(
      `type = $1 AND doc->>'threadKey' = $2`,
      [DOC_TYPE.CHAT_THREAD_MEMBER, threadKey],
    );
    for (const m of members) {
      await this.base.pointDelete(DOC_TYPE.CHAT_THREAD_MEMBER, threadKey, m.userId);
    }
  }

  override async findById(id: string): Promise<ChatMessage | null> {
    const rows = await this.base.queryDocs<ChatMessage>(
      `type = $1 AND id = $2`,
      [DOC_TYPE.CHAT_MESSAGE, id],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async update(id: string, patch: Partial<ChatMessage>): Promise<ChatMessage | null> {
    const existing = await this.findById(id);
    if (!existing) return null;
    const merged: ChatMessage = { ...existing, ...patch, id: existing.id };
    // An edit re-indexes; a tombstone leaves the search index — a deleted
    // message must not remain findable by the words it no longer shows.
    return this.base.upsert(DOC_TYPE.CHAT_MESSAGE, merged.threadKey, {
      ...merged,
      ...(merged.deletedAt ? {} : { searchText: merged.text }),
    });
  }

  // ── reactions ─────────────────────────────────────────────────────────────
  // Same partition as the messages (pk = threadKey), so every reaction on a
  // page comes back through the (org_id, type, pk) index in one round trip.
  override async addReaction(r: ChatReaction): Promise<void> {
    await this.base.upsert(DOC_TYPE.CHAT_REACTION, r.threadKey, r);
  }

  override async removeReaction(threadKey: string, id: string): Promise<boolean> {
    return this.base.pointDelete(DOC_TYPE.CHAT_REACTION, id, threadKey);
  }

  override async findReaction(threadKey: string, id: string): Promise<ChatReaction | null> {
    return this.base.pointRead<ChatReaction>(DOC_TYPE.CHAT_REACTION, id, threadKey);
  }

  override async reactionsForMessages(
    threadKey: string,
    messageIds: string[],
  ): Promise<ChatReaction[]> {
    if (!messageIds.length) return [];
    return this.base.queryDocs<ChatReaction>(
      `type = $1 AND pk = $2 AND doc->>'messageId' = ANY($3)`,
      [DOC_TYPE.CHAT_REACTION, threadKey, messageIds],
    );
  }

  /** Both types, one call — see the base class for why they are never split. */
  override async deleteAllForUser(
    userId: string,
  ): Promise<{ messages: number; reactions: number }> {
    const mine = await this.base.queryDocs<{ id: string; threadKey: string }>(
      `type = $1 AND doc->>'fromId' = $2`,
      [DOC_TYPE.CHAT_MESSAGE, userId],
    );
    let messages = 0;
    for (const m of mine) {
      if (await this.base.pointDelete(DOC_TYPE.CHAT_MESSAGE, m.id, m.threadKey)) messages += 1;
    }

    const reacted = await this.base.queryDocs<{ id: string; threadKey: string }>(
      `type = $1 AND doc->>'userId' = $2`,
      [DOC_TYPE.CHAT_REACTION, userId],
    );
    let reactions = 0;
    for (const r of reacted) {
      if (await this.base.pointDelete(DOC_TYPE.CHAT_REACTION, r.id, r.threadKey)) reactions += 1;
    }
    return { messages, reactions };
  }

  override async removeReactionsFor(threadKey: string, messageId: string): Promise<void> {
    const rows = await this.reactionsForMessages(threadKey, [messageId]);
    for (const r of rows) await this.base.pointDelete(DOC_TYPE.CHAT_REACTION, r.id, threadKey);
  }

  /** One row per (org, window). Deterministic id, so marking twice is one row. */
  override async wasAnnounced(orgId: string, windowFrom: string): Promise<boolean> {
    const id = `digest:${windowFrom}`;
    const row = await this.base.pointRead<{ id: string }>(DOC_TYPE.CHAT_ANNOUNCE, id, orgId);
    return Boolean(row);
  }

  override async markAnnounced(orgId: string, windowFrom: string): Promise<void> {
    const id = `digest:${windowFrom}`;
    await this.base.upsert(DOC_TYPE.CHAT_ANNOUNCE, orgId, {
      id,
      orgId,
      windowFrom,
      at: new Date().toISOString(),
    });
  }

  override async clearAnnounced(orgId: string, windowFrom: string): Promise<void> {
    await this.base.pointDelete(DOC_TYPE.CHAT_ANNOUNCE, `digest:${windowFrom}`, orgId);
  }

  // ── replies ───────────────────────────────────────────────────────────────
  // Counted across the WHOLE thread, not just the page: a reply to an old
  // message would otherwise go uncounted and the parent would read "no replies".
  override async repliesTo(threadKey: string, parentIds: string[]): Promise<ChatMessage[]> {
    if (!parentIds.length) return [];
    return this.base.queryDocs<ChatMessage>(`type = $1 AND pk = $2 AND doc->>'replyTo' = ANY($3)`, [
      DOC_TYPE.CHAT_MESSAGE,
      threadKey,
      parentIds,
    ]);
  }

  override async listReplies(threadKey: string, parentId: string): Promise<ChatMessage[]> {
    return this.base.queryDocs<ChatMessage>(
      `type = $1 AND pk = $2 AND doc->>'replyTo' = $3`,
      [DOC_TYPE.CHAT_MESSAGE, threadKey, parentId],
      { orderBy: `doc->>'createdAt' ASC, id ASC` },
    );
  }

  override async listThread(
    threadKey: string,
    after?: string,
    limit = 100,
  ): Promise<ChatMessage[]> {
    // DESC + limit picks the newest N, then flip to oldest→newest for the UI.
    // Filter on pk (== threadKey) so the (org_id, type, pk) index serves the
    // read instead of a JSON scan.
    const params: unknown[] = [DOC_TYPE.CHAT_MESSAGE, threadKey];
    let where = `type = $1 AND pk = $2`;
    if (after) {
      const pipe = after.indexOf('|');
      if (pipe >= 0) {
        // Composite cursor: row-value compare on (createdAt, id) so two messages
        // sharing a millisecond are neither dropped nor duplicated past it.
        params.push(after.slice(0, pipe), after.slice(pipe + 1));
        where += ` AND (doc->>'createdAt', id) > ($${params.length - 1}, $${params.length})`;
      } else {
        params.push(after);
        where += ` AND doc->>'createdAt' > $${params.length}`;
      }
    }
    // With a cursor we want the OLDEST N past it, so the poller cannot skip a
    // burst: DESC+LIMIT would return the newest N and silently strand
    // everything between the cursor and them. Without a cursor (first load) the
    // newest N is exactly right.
    if (after) {
      return this.base.queryDocs<ChatMessage>(where, params, {
        orderBy: `doc->>'createdAt' ASC, id ASC`,
        limit,
      });
    }
    const rows = await this.base.queryDocs<ChatMessage>(where, params, {
      orderBy: `doc->>'createdAt' DESC, id DESC`,
      limit,
    });
    return rows.reverse();
  }

  override async listInvolving(userId: string, limit = 300): Promise<ChatMessage[]> {
    // `toId IS NOT NULL` keeps channel and session posts out of the DM inbox.
    return this.base.queryDocs<ChatMessage>(
      `type = $1 AND (doc->>'fromId' = $2 OR doc->>'toId' = $2) AND doc->>'toId' IS NOT NULL`,
      [DOC_TYPE.CHAT_MESSAGE, userId],
      { orderBy: `doc->>'createdAt' DESC`, limit },
    );
  }

  override async listUnread(threadKey: string, userId: string): Promise<ChatMessage[]> {
    return this.base.queryDocs<ChatMessage>(
      `type = $1 AND pk = $2 AND doc->>'toId' = $3 AND (doc->>'readAt') IS NULL`,
      [DOC_TYPE.CHAT_MESSAGE, threadKey, userId],
    );
  }

  // ── thread headers + memberships ────────────────────────────────────────
  //
  //   CHAT_THREAD        pk = threadKey, id = threadKey  (one row per thread)
  //   CHAT_THREAD_MEMBER pk = userId,    id = threadKey  (my-threads is one
  //                                                       partition read)

  override async upsertThread(thread: ChatThread): Promise<ChatThread> {
    return this.base.upsert(DOC_TYPE.CHAT_THREAD, thread.threadKey, {
      ...thread,
      id: thread.threadKey,
    });
  }

  override async getThreads(threadKeys: string[]): Promise<ChatThread[]> {
    if (!threadKeys.length) return [];
    // Explicit ::text[] so Postgres never has to infer the array's type.
    const params: unknown[] = [DOC_TYPE.CHAT_THREAD, threadKeys];
    return this.base.queryDocs<ChatThread>(`type = $1 AND pk = ANY($2::text[])`, params, {
      limit: threadKeys.length,
    });
  }

  override async upsertMembership(member: ChatThreadMember): Promise<ChatThreadMember> {
    return this.base.upsert(DOC_TYPE.CHAT_THREAD_MEMBER, member.userId, {
      ...member,
      id: member.threadKey,
    });
  }

  override async findMembership(
    userId: string,
    threadKey: string,
  ): Promise<ChatThreadMember | null> {
    const rows = await this.base.queryDocs<ChatThreadMember>(
      `type = $1 AND pk = $2 AND id = $3`,
      [DOC_TYPE.CHAT_THREAD_MEMBER, userId, threadKey],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async listMemberships(userId: string): Promise<ChatThreadMember[]> {
    return this.base.queryDocs<ChatThreadMember>(`type = $1 AND pk = $2`, [
      DOC_TYPE.CHAT_THREAD_MEMBER,
      userId,
    ]);
  }
}
