import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';

/**
 * Thin server-side client for generating an Individual Progress Story by calling
 * Anthropic's Messages API directly. The API key is read from config/env and
 * NEVER leaves the server — only the finished narrative is returned to callers.
 *
 * Non-streaming: the story is generated once, persisted, and served from the DB
 * on subsequent views, so a single request/response is the right shape (and it
 * sidesteps the global ResponseWrapperInterceptor, which would wrap an SSE
 * stream). Output is small (~250 words), well under the SDK/HTTP timeout, so a
 * non-streaming call is safe.
 */

// The story is generated once per (member, window) and cached in the DB, so the
// per-call cost is negligible — use the high-quality default. Adaptive thinking
// is intentionally omitted: a short evidence-grounded summary doesn't need it,
// and skipping it keeps latency and token spend down (Opus 4.8 runs without
// thinking when the `thinking` field is absent).
const MODEL = 'claude-opus-4-8';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const MAX_TOKENS = 700; // ~250 words of narrative, with headroom.

export interface StoryPromptInput {
  /** Display name of the member the story is about. */
  personName?: string;
  /** Human label for the window (e.g. "This Week"). */
  timeframe?: string;
  /** Pre-formatted, Tier-1-safe evidence block (sessions, check-ins, signals). */
  evidence: string;
}

@Injectable()
export class StoryLlmClient {
  private readonly logger = new Logger(StoryLlmClient.name);

  constructor(private readonly cfg: AppConfigService) {}

  isConfigured(): boolean {
    return this.cfg.isStoryConfigured();
  }

  get model(): string {
    return MODEL;
  }

  private assertConfigured(): void {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException(
        'Story generation is not configured — set ropeteam.storyApiKey in ' +
          'coder.json or STORY_API_KEY in the environment.',
      );
    }
  }

  /**
   * The full user-message prompt for one story — the SOLE definition of the
   * narrative's format, tone, and shape. Extracted so the server-side path
   * (`generate`) and the desktop path (member's own Claude Code CLI) feed the
   * model the EXACT same prompt; only the model/credential differs. Pure — no
   * config or network — so it's safe to call without a story key configured.
   */
  buildPrompt(input: StoryPromptInput): string {
    const name = (input.personName ?? '').trim();

    const timeframe = input.timeframe ?? 'the selected period';
    return (
      'You are writing a short progress STORY about an individual contributor for their ' +
      'MANAGER — something a busy manager reads once and immediately gets. It should read like ' +
      'a crisp update from a thoughtful teammate, not a data dump. Use ONLY the provided ' +
      'inputs (check-ins, session summaries, work items, status signals). Never invent ' +
      'accomplishments or specifics not in the data.\n\n' +
      `Cover ONLY activity within the timeframe: ${timeframe}. Do not describe or infer work ` +
      'outside it. This is one specific period, not the person overall.\n\n' +
      'SHAPE — follow it exactly, as PLAIN TEXT (no markdown, no bullet points, no field ' +
      'labels, no headings):\n' +
      '• Line 1 — a single punchy HEADLINE (max ~14 words) capturing the one thing the manager ' +
      'should take away: the biggest concrete outcome or the current state — lead with the actual ' +
      'work, NOT a momentum/ramp word ("ramped up", "ramping up"). A complete sentence, specific, ' +
      'no trailing period is fine.\n' +
      '• Then a blank line.\n' +
      '• A short paragraph (2–4 sentences): what they worked on this period and where it stands. ' +
      'Spend MOST of it on the concrete, specific work — the real features, projects, and bugs — ' +
      "because that is what makes one person's story different from another's; lead with the " +
      'most meaningful thing and name real things. If the inputs list OPEN BLOCKERS, surface them ' +
      'clearly and EARLY and state each plainly — never bury a blocker. But if there are NO ' +
      'blockers, say NOTHING about blockers — do NOT write "no blockers", "none reported", or ' +
      'anything noting their absence; simply omit the topic. Mention momentum ONLY when it is a ' +
      'notable change AND only woven into a sentence about the work — never as a stock standalone ' +
      'line such as "activity picked up compared to a quiet prior period". Do NOT label their ' +
      'working style with a term (e.g. "orchestrating", "coordinating across threads"); let the ' +
      'concrete work show how they worked.\n' +
      '• Then a blank line.\n' +
      '• A short final paragraph (1–2 sentences) on what is next — ONLY if the check-ins or ' +
      'work explicitly point to specific upcoming work. If there is no concrete next step, ' +
      'omit this paragraph entirely rather than inventing one. A continuation of work already ' +
      'described is NOT a next step — do not restate the current in-progress work as "what is ' +
      'next"; include this only for genuinely NEW, specific upcoming work. Never add filler like ' +
      '"next steps follow naturally" or speculation about dependencies to monitor.\n\n' +
      'STYLE: factual and evidence-based; warm but neutral and professional; active voice; ' +
      'vary sentence length; cut hedging and filler; flag real blockers plainly without ' +
      'editorializing. Do NOT cite raw activity counts (files touched, commands run, sessions, ' +
      'or prompts) as if they were accomplishments — a manager cares about outcomes and value, ' +
      'not volume; describe what was built or resolved instead. If a numeric signal such as a ' +
      'closure rate is provided, do NOT drop it in as a bare percentage the reader cannot ' +
      'calibrate — give it brief meaning or omit it (prefer omitting over an uncontextualized ' +
      'number). Avoid generic status filler ("still in flight", "in progress rather than ' +
      'wrapped", "much of what they opened remains open") unless you name the SPECIFIC unfinished ' +
      'item. Two different people should read differently — if your sentences would fit anyone, ' +
      'you are describing signals instead of their actual work. ' +
      (name
        ? `Refer to the person as "${name}" (then he/she/they as natural). NEVER use an email ` +
          'address as their name. '
        : '') +
      'If a session title reads as a random string, hash, or meaningless identifier (e.g. ' +
      '"asdhtvj"), do NOT quote it — describe that work generically from its summary, or omit ' +
      'it. If the inputs include a "Full-period rollup" line, the detailed sessions are only ' +
      'the most significant ones — use the rollup to convey the overall scope/breadth of the ' +
      'period (how much work, which projects) rather than implying the detailed few are ' +
      'everything. Total length ~120–200 words. Respond with ONLY the headline and paragraphs ' +
      'in the shape above — no preamble, no JSON.\n\n' +
      `TIMEFRAME: ${timeframe}\n\n` +
      'INPUTS:\n' +
      input.evidence
    );
  }

  /** Generate the manager-facing narrative. Returns trimmed prose (150–250 words). */
  async generate(input: StoryPromptInput): Promise<string> {
    this.assertConfigured();
    const prompt = this.buildPrompt(input);

    let res: Response;
    try {
      res = await fetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.cfg.storyApiKey,
          'anthropic-version': ANTHROPIC_VERSION,
        },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: MAX_TOKENS,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Story LLM request failed to reach the proxy: ${detail}`);
      throw new ServiceUnavailableException('Story generation is temporarily unavailable.');
    }

    const rawText = await res.text().catch(() => '');
    if (!res.ok) {
      this.logger.warn(`Story LLM ${res.status}: ${rawText.slice(0, 400)}`);
      throw new ServiceUnavailableException(`Story generation failed (${res.status}).`);
    }

    let data: { content?: Array<{ type?: string; text?: string }> };
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new ServiceUnavailableException('Story generation returned an unreadable response.');
    }

    const narrative = (data.content ?? [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('')
      .trim();

    if (!narrative) {
      throw new ServiceUnavailableException('Story generation returned an empty summary.');
    }
    return narrative;
  }
}
