import { Injectable } from '@nestjs/common';
import { currentOrgId } from '../../common/context/org-context.js';
import { ThreadAccess } from '../chat/thread-access.js';
import type { ChatMessage } from '../chat/chat.types.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { RopeteamService } from '../ropeteam/ropeteam.service.js';
import { DOC_TYPE } from '../storage/doc-types.js';
import { SearchRepository } from './search.repository.js';

const RAW_LIMIT = 100;
const RESULT_LIMIT = 20;

export interface SearchResult {
  kind: 'message' | 'session';
  rank: number;
  /** Message hits — enough to open the thread and show a preview. */
  threadKey?: string;
  messageId?: string;
  preview?: string;
  fromId?: string;
  createdAt?: string;
  /** Session hits — a POINTER, never content: the reader opens the
   *  conversation through the transcript door, which decrypts and logs. */
  memberId?: string;
  sessionId?: string;
  title?: string;
  project?: string;
  endedAt?: string;
}

/**
 * Search over what the org stores of its conversations — chat messages and
 * transcript chunks — behind the same doors every other read runs.
 *
 * A match is not a grant. Every chat hit re-runs the thread door as the
 * actor; every transcript hit resolves through the actor's snapshot view of
 * that member, so private, forgotten, floored and invisible sessions cannot
 * surface even though their lexemes sit in the index. Transcript hits return
 * pointers only — nothing decrypts here, and opening a hit walks
 * getSessionTranscript with its access logging intact.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly repo: SearchRepository,
    private readonly access: ThreadAccess,
    private readonly ropeteam: RopeteamService,
    private readonly orgs: OrgsRepository,
  ) {}

  async search(
    actorId: string,
    rawQuery: string,
    actorRole?: OrgRole,
  ): Promise<{ results: SearchResult[] }> {
    const query = (rawQuery ?? '').trim().slice(0, 200);
    if (query.length < 2) return { results: [] };
    const hits = await this.repo.search(
      [DOC_TYPE.CHAT_MESSAGE, DOC_TYPE.ROPE_TRANSCRIPT],
      query,
      RAW_LIMIT,
    );
    const [messages, sessions] = await Promise.all([
      this.messageResults(
        actorId,
        hits.filter((h) => h.type === DOC_TYPE.CHAT_MESSAGE),
        actorRole,
      ),
      this.sessionResults(
        actorId,
        hits.filter((h) => h.type === DOC_TYPE.ROPE_TRANSCRIPT),
      ),
    ]);
    return {
      results: [...messages, ...sessions].sort((a, b) => b.rank - a.rank).slice(0, RESULT_LIMIT),
    };
  }

  private async messageResults(
    actorId: string,
    hits: { pk: string; doc: unknown; rank: number }[],
    actorRole?: OrgRole,
  ): Promise<SearchResult[]> {
    if (!hits.length) return [];
    // One door verdict per THREAD, not per message — a channel with ten hits
    // is one check.
    const byThread = new Map<string, typeof hits>();
    for (const h of hits) {
      const list = byThread.get(h.pk) ?? [];
      list.push(h);
      byThread.set(h.pk, list);
    }
    const keys = [...byThread.keys()];
    const verdicts = await Promise.all(
      keys.map((k) =>
        this.access.assertCanAccess(actorId, k, actorRole).then(
          () => true,
          () => false,
        ),
      ),
    );
    const out: SearchResult[] = [];
    keys.forEach((key, i) => {
      if (!verdicts[i]) return;
      for (const h of byThread.get(key)!) {
        const m = h.doc as ChatMessage;
        if (m.deletedAt) continue;
        out.push({
          kind: 'message',
          rank: h.rank,
          threadKey: key,
          messageId: m.id,
          preview: (m.text ?? '').slice(0, 140),
          fromId: m.fromId,
          createdAt: m.createdAt,
        });
      }
    });
    return out;
  }

  private async sessionResults(
    actorId: string,
    hits: { pk: string; doc: unknown; rank: number }[],
  ): Promise<SearchResult[]> {
    if (!hits.length) return [];
    // The org knob is the transcript kill switch — off means no hit either.
    const org = await this.orgs.findById(currentOrgId());
    if (org?.transcriptSync !== true) return [];
    // pk is the member; their snapshot — read AS THE ACTOR — is the door.
    // getMemberSnapshot throws for a stranger, omits private/forgotten/floored
    // sessions, and its title/project are card facts the actor already sees.
    const byMember = new Map<string, typeof hits>();
    for (const h of hits) {
      const list = byMember.get(h.pk) ?? [];
      list.push(h);
      byMember.set(h.pk, list);
    }
    const out = new Map<string, SearchResult>();
    for (const [memberId, list] of byMember) {
      const snap = await this.ropeteam.getMemberSnapshot(actorId, memberId).catch(() => null);
      if (!snap) continue;
      const sessions = new Map((snap.sessions ?? []).map((s) => [s.sessionId, s]));
      for (const h of list) {
        const sessionId = (h.doc as { sessionId?: string }).sessionId ?? '';
        const s = sessions.get(sessionId);
        if (!s) continue;
        const prev = out.get(sessionId);
        if (prev && prev.rank >= h.rank) continue;
        out.set(sessionId, {
          kind: 'session',
          rank: h.rank,
          memberId,
          sessionId,
          title: s.title,
          project: s.project,
          endedAt: s.endedAt ?? s.startedAt,
        });
      }
    }
    return [...out.values()];
  }
}
