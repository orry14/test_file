import { Injectable } from '@nestjs/common';
import { currentOrgId } from '../../common/context/org-context.js';
import { ThreadAccess } from '../chat/thread-access.js';
import type { ChatMessage } from '../chat/chat.types.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import { RopeteamService } from '../ropeteam/ropeteam.service.js';
import { searchTokens, transcriptCryptoConfigured } from '../ropeteam/transcript-crypto.js';
import { DOC_TYPE } from '../storage/doc-types.js';
import { SearchRepository } from './search.repository.js';

const PAGE = 100;
const MAX_PAGES = 3;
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
 * surface even though their tokens sit in the index. Transcript hits return
 * pointers only — nothing decrypts here, and opening a hit walks
 * getSessionTranscript with its access logging intact. The transcript query
 * itself runs through the same per-org keyed tokens the index stores, so no
 * raw word of a conversation ever appears in a SQL statement.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly repo: SearchRepository,
    private readonly access: ThreadAccess,
    private readonly teams: TeamsService,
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
    const [messages, sessions] = await Promise.all([
      this.messageResults(actorId, query, actorRole),
      this.sessionResults(actorId, query, actorRole),
    ]);
    return {
      results: [...messages, ...sessions].sort((a, b) => b.rank - a.rank).slice(0, RESULT_LIMIT),
    };
  }

  /**
   * Chat hits, paged: the ranked candidate set is org-wide, so a page whose
   * hits all fail the door must not read as "nothing found" — keep paging
   * until results fill or the index runs dry.
   */
  private async messageResults(
    actorId: string,
    query: string,
    actorRole?: OrgRole,
  ): Promise<SearchResult[]> {
    const out: SearchResult[] = [];
    for (let offset = 0; offset < PAGE * MAX_PAGES && out.length < RESULT_LIMIT; offset += PAGE) {
      const page = await this.repo.search([DOC_TYPE.CHAT_MESSAGE], query, {
        limit: PAGE,
        offset,
      });
      if (!page.length) break;
      // One door verdict per THREAD, not per message.
      const byThread = new Map<string, typeof page>();
      for (const h of page) {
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
      if (page.length < PAGE) break;
    }
    return out;
  }

  private async sessionResults(
    actorId: string,
    query: string,
    actorRole?: OrgRole,
  ): Promise<SearchResult[]> {
    // The org knob is the transcript kill switch — off means no hit either —
    // and without the master key nothing was ever indexed to find.
    if (!transcriptCryptoConfigured()) return [];
    const org = await this.orgs.findById(currentOrgId());
    if (org?.transcriptSync !== true) return [];
    // The candidate set is scoped to members the actor may see BEFORE the
    // ranked LIMIT — visibility is enumerable here (pk = memberId), so
    // invisible members' rows never occupy a result slot.
    const staff = callerIsOrgStaff(actorRole);
    const pkIn = staff ? undefined : [...(await this.teams.listTeammateIds(actorId))];
    if (pkIn && !pkIn.includes(actorId)) pkIn.push(actorId);
    const tokened = searchTokens(currentOrgId(), query);
    if (!tokened) return [];
    const hits = await this.repo.search([DOC_TYPE.ROPE_TRANSCRIPT], tokened, {
      limit: PAGE,
      ...(pkIn ? { pkIn } : {}),
    });
    if (!hits.length) return [];
    // pk is the member; their snapshot — read AS THE ACTOR — is the door.
    // getMemberSnapshot throws for a stranger, and a session absent from it
    // (forgotten, floored) or flagged private never surfaces.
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
        if (!s || s.private) continue;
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
