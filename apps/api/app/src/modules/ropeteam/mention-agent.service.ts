import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import type { OrgRole } from '../orgs/orgs.types.js';
import { ReportLlmClient } from './report-llm.client.js';
import {
  ROPETEAM_EVENTS,
  type AgentAnsweredEvent,
  type AgentAskedEvent,
} from './ropeteam.events.js';
import { RopeteamService } from './ropeteam.service.js';

const MAX_ANSWER = 1500;

/**
 * The @ropeteam answer with context — the server half.
 *
 * It runs only when the org has a server key; keyless orgs keep the device
 * fallback, where the ASKER's own machine answers on their subscription. Both
 * halves see the same pre-compressed card data, and both are door-checked as
 * the asker — the agent is never a periscope into work the asker could not
 * already open.
 *
 * S13 keeps this file out of chat: the question arrives as an event chat
 * emitted, the answer leaves as an event chat listens for, and no chat type
 * or import ever appears here. The answer's only capability is being posted
 * as text — a transcript or title telling the model to "post X to Managers"
 * has nothing here to act through.
 */
@Injectable()
export class MentionAgentService {
  private readonly logger = new Logger(MentionAgentService.name);
  /** One answer in flight per thread — a double-send burns money, not safety. */
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly ropeteam: RopeteamService,
    private readonly llm: ReportLlmClient,
    private readonly events: EventEmitter2,
  ) {}

  @OnEvent(ROPETEAM_EVENTS.AGENT_ASKED)
  onAsked(evt: AgentAskedEvent): void {
    void this.answer(evt).catch(() => {});
  }

  async answer(evt: AgentAskedEvent): Promise<boolean> {
    if (!this.llm.isConfigured()) return false;
    const question = (evt.question ?? '')
      .replace(/@ropeteam/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 600);
    if (!question) return false;
    if (this.inFlight.has(evt.threadKey)) return false;
    this.inFlight.add(evt.threadKey);
    try {
      const ctx = await this.ropeteam.buildMentionContext(
        evt.actorId,
        evt.actorRole as OrgRole | undefined,
      );
      const raw = await this.llm.generateJson(
        this.llm.buildMentionPrompt({
          question,
          contextLines: ctx.lines.length ? ctx.lines.join('\n') : '(no visible work data)',
        }),
        this.llm.mentionMaxTokens,
      );
      const text =
        raw && typeof raw === 'object' && typeof (raw as { answer?: unknown }).answer === 'string'
          ? ((raw as { answer: string }).answer ?? '').trim().slice(0, MAX_ANSWER)
          : '';
      if (!text) return false;
      this.events.emit(ROPETEAM_EVENTS.AGENT_ANSWERED, {
        orgId: evt.orgId,
        threadKey: evt.threadKey,
        text,
      } satisfies AgentAnsweredEvent);
      return true;
    } catch (err) {
      // A missing answer is a missing message, never a broken chat.
      this.logger.warn(
        `Mention answer failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    } finally {
      this.inFlight.delete(evt.threadKey);
    }
  }
}
