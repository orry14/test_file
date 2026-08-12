import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';

/**
 * Thin server-side client for generating an Individual Progress Story by calling
 * Anthropic's Messages API directly. The API key is read from config/env and
 * NEVER leaves the server — only the finished narrative is returned to callers.
 *
 * Non-streaming, deliberately, and the reason is a size threshold rather than a
 * preference. Node's fetch drops a silent socket at 300s, which is what killed
 * every server-side digest: that call writes for minutes, so it MUST stream. A
 * story is a few hundred words — under a minute of writing — so a single
 * request/response is safe and also sidesteps the global
 * ResponseWrapperInterceptor. If this ever grows to report scale, it has to
 * stream too; the rule is about how long the model writes, not which endpoint
 * it is.
 */

// The story is generated once per (member, window) and cached in the DB, so the
// per-call cost is negligible — use the high-quality default. Adaptive thinking
// is intentionally omitted: a short evidence-grounded summary doesn't need it,
// and skipping it keeps latency and token spend down (Opus 4.8 runs without
// thinking when the `thinking` field is absent).
const MODEL = 'claude-opus-4-8';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
// ~450 words of narrative needs roughly 650 tokens; this is deliberate headroom
// on top. A truncated STORY is more dangerous than a truncated report: the
// report is JSON and fails to parse, so it is thrown away, whereas prose cut
// mid-sentence still saves and reads like a finished story. Hence the room, and
// hence the stop_reason check below.
const MAX_TOKENS = 2200;
// A wedged call should fail loudly and quickly rather than hang until the
// socket drops and reports a bare "fetch failed".
const REQUEST_TIMEOUT_MS = 180_000;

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
      'You are writing a progress STORY about an individual contributor for their ' +
      'MANAGER — a substantial but readable account of their period, not a status blurb. It should read like ' +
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
      '• PARAGRAPH 1 (4–6 sentences) — the headline work: what they actually built, fixed or ' +
      'shipped, named specifically, and where it stands now. Spend most of it on the concrete ' +
      "work — the real features, projects and bugs — because that is what makes one person's " +
      "story different from another's. Lead with the most meaningful thing and name real " +
      'things.\n' +
      '• Then a blank line.\n' +
      '• PARAGRAPH 2 (4–6 sentences) — the rest of the period: the other threads they carried, ' +
      'which projects they moved between, and how the pieces relate. This is where breadth ' +
      'goes. If a "Full-period rollup" line is provided, use it here to convey the true scope ' +
      'of the period rather than implying the detailed few sessions were everything.\n' +
      '• Then a blank line.\n' +
      '• PARAGRAPH 3 (3–5 sentences) — the throughline: what these threads ADD UP TO. How the ' +
      'pieces relate, which of them is the centre of gravity, and what state their overall ' +
      'effort is in as the period closes. This is the one thing a per-session breakdown ' +
      'cannot give a manager, so it is where the story earns its place. Write it as SYNTHESIS ' +
      'of what you already stated above — introduce NO new project, claim or fact here, and ' +
      'if the period genuinely holds only one piece of work, omit this paragraph rather than ' +
      'restating that work in different words.\n' +
      '• Then a blank line.\n' +
      '• PARAGRAPH 4 (3–4 sentences) — friction: open blockers, work that stalled, or something ' +
      'that took far longer than it should have. State each plainly and surface it early. OMIT ' +
      'THIS PARAGRAPH ENTIRELY if the inputs show no blockers — never write "no blockers", ' +
      '"none reported", or anything noting their absence.\n' +
      '• Then a blank line.\n' +
      '• PARAGRAPH 5 (1–2 sentences) — what is next, ONLY if the check-ins or work explicitly ' +
      'point to specific upcoming work. A continuation of work already described is NOT a next ' +
      'step — do not restate current in-progress work as "what is next". If there is no ' +
      'concrete next step, omit this paragraph rather than inventing one. Never add filler like ' +
      '"next steps follow naturally" or speculation about dependencies to monitor.\n\n' +
      'Mention momentum ONLY when it is a notable change AND only woven into a sentence about ' +
      'the work — never as a stock standalone line such as "activity picked up compared to a ' +
      'quiet prior period". Do NOT label their working style with a term (e.g. "orchestrating", ' +
      '"coordinating across threads"); let the concrete work show how they worked.\n\n' +
      'NEVER LIST SOURCE FILE NAMES. A manager does not know what avatar-bridge.ts or ' +
      'runtime.js is, and a sentence built from a file inventory tells them nothing about what ' +
      'was achieved — it is volume wearing the costume of detail. Name the FEATURE, subsystem, ' +
      'product area or project instead ("the avatar and voice pipeline", "the companion ' +
      'runtime", "app/web parity"). Mention a specific file only when the file itself is the ' +
      'point a manager would act on, which is almost never. The same goes for filling a ' +
      'paragraph with a list of anything — projects, tools, components: if a sentence would ' +
      'read the same with the names swapped out, it is not carrying information.\n\n' +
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
      'A "conversation excerpt" under a session is a few redacted turns from that work — use it ' +
      'only to ground what the session was about; quote nothing from it verbatim, and never ' +
      'surface a secret, path or identifier it may still contain. ' +
      'If a session title reads as a random string, hash, or meaningless identifier (e.g. ' +
      '"asdhtvj"), do NOT quote it — describe that work generically from its summary, or omit ' +
      'it. If the inputs include a "Full-period rollup" line, the detailed sessions are only ' +
      'the most significant ones — use the rollup to convey the overall scope/breadth of the ' +
      'period (how much work, which projects) rather than implying the detailed few are ' +
      'everything.\n\n' +
      'LENGTH IS A CONSEQUENCE OF HOW MUCH REAL WORK THERE IS, NEVER A TARGET. A full period ' +
      'with several projects and a full week of work runs ~320–420 words across those paragraphs; a thin one must be SHORTER, and a member ' +
      'with a single day of work gets a few sentences. Padding a quiet period to reach a ' +
      'length, or stretching one piece of work across four paragraphs, is a worse failure than ' +
      'writing something brief — every sentence must be traceable to the inputs. Respond with ' +
      'ONLY the headline and paragraphs in the shape above — no preamble, no JSON.\n\n' +
      `TIMEFRAME: ${timeframe}\n\n` +
      'INPUTS:\n' +
      input.evidence
    );
  }

  /** Generate the manager-facing narrative. Returns trimmed prose — ~350–450 words for a full period. */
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
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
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

    let data: { content?: Array<{ type?: string; text?: string }>; stop_reason?: string };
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

    // Prose that ran out of room still reads like a finished story — there is no
    // parse error to catch, so it would be saved and shown to a manager with the
    // last sentence missing. Say so where someone will see it.
    if (data.stop_reason === 'max_tokens') {
      this.logger.error(
        `Story hit the ${MAX_TOKENS}-token ceiling and was cut off mid-sentence — ` +
          'raise the budget; the narrative is incomplete, not malformed.',
      );
    }

    if (!narrative) {
      throw new ServiceUnavailableException('Story generation returned an empty summary.');
    }
    return narrative;
  }
}
