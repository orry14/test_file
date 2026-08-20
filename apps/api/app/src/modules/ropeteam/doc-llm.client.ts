import { Injectable } from '@nestjs/common';
import { PRD_SECTIONS } from '@ropeteam/contracts';
import { AppConfigService } from '../config/config.service.js';
import { ReportLlmClient } from './report-llm.client.js';

/**
 * Prompt definitions for the two project documents — the PRD and the decision
 * log — plus the server-side generation path used when no device produces one.
 *
 * Same contract as the report/story clients: the prompts live here and only
 * here, the member's own Claude CLI and the server call the SAME builder, and
 * both builders are pure — safe to call with no API key configured.
 */

/**
 * A PRD is six sections of prose over evidence the server already trimmed.
 * Measured with doc:probe before shipping; sized with headroom because a
 * truncated reply parses to nothing and reads as a malformed answer — the
 * digest lesson.
 */
const PRD_MAX_TOKENS = 12000;
/**
 * The decision log echoes every stored entry back plus the new ones, so its
 * output grows with the log. Entries are one title and a few sentences each;
 * this covers a log far past the server-side entry cap.
 */
const DECISIONS_MAX_TOKENS = 8000;

export interface PrdPromptInput {
  projectName: string;
  /** Pre-formatted, Tier-1-safe evidence block (sessions, commits, roster size). */
  evidence: string;
  /** The current revision's sections as JSON, or undefined for a first draft. */
  previousSections?: string;
}

export interface DecisionsPromptInput {
  projectName: string;
  /** The stored entries as JSON — the model must echo them verbatim. */
  priorEntries: string;
  evidence: string;
}

const DOC_GROUNDING_RULES = [
  'GROUNDING — every claim must trace to the provided evidence.',
  '  Never invent features, requirements, decisions, or specifics that are not in the inputs.',
  '  Name features, subsystems and product areas — NEVER source file names or paths. A file',
  '  inventory is volume wearing the costume of detail.',
  '  Describe the work and the product, never the people. Do not name or evaluate anyone.',
  '  Never name a cost, a token count, or any volume figure.',
  '  If the evidence does not support a section or a decision, say less rather than padding.',
].join('\n');

@Injectable()
export class DocLlmClient {
  constructor(
    private readonly cfg: AppConfigService,
    private readonly reportLlm: ReportLlmClient,
  ) {}

  isConfigured(): boolean {
    return this.cfg.isStoryConfigured();
  }

  get model(): string {
    return this.reportLlm.model;
  }

  get prdMaxTokens(): number {
    return PRD_MAX_TOKENS;
  }

  get decisionsMaxTokens(): number {
    return DECISIONS_MAX_TOKENS;
  }

  /**
   * The PRD prompt — the sole definition of the document's shape. The section
   * skeleton is the server's; the model only fills prose into it, the same
   * division of labour as the day spine.
   */
  buildPrdPrompt(input: PrdPromptInput): string {
    const sectionSpec = PRD_SECTIONS.map((s) => `  "${s.key}" — ${s.title}`).join('\n');
    return [
      'You are maintaining the living PRD of a software project for the team that builds it. It is',
      'read by teammates and managers to understand what the project is, where it stands, and what',
      'is in or out of scope — not to see a diary of activity.',
      '',
      `The project is "${input.projectName}".`,
      '',
      DOC_GROUNDING_RULES,
      '',
      'SECTIONS — use exactly these keys, nothing else:',
      sectionSpec,
      '',
      'Write plain prose. Paragraphs are separated by blank lines; a line starting with "- " is a',
      'bullet. No markdown headings, no code fences.',
      'overview: 2-4 sentences a newcomer reads first. problem_goal: what problem this solves and',
      'what done looks like. current_state: where the work actually stands today, from the recent',
      'work below. requirements_scope: what the project must do, as it is currently understood.',
      'out_of_scope: only what the evidence shows was deliberately excluded.',
      'open_questions: genuinely unresolved things the recent work surfaced.',
      '',
      // EVERY section may be empty, not just two. Previously only out_of_scope
      // and open_questions carried the permission, so the other four had to
      // produce prose whether or not the evidence contained any — and the
      // measured result was "Requirements & scope: provide git helpers within
      // the desktop application's git layer", a sentence that restates the
      // project's name back at the reader. An empty section is a true statement
      // that nothing is known; a padded one is a false statement that something
      // is.
      'LEAVE A SECTION EMPTY rather than padding it. This applies to EVERY section, including',
      'overview and requirements_scope. A section that only restates the project name, or',
      'paraphrases the section title back, is worse than an empty one — it looks like knowledge',
      'and carries none. If the evidence does not tell you what this project must do, say so in',
      'open_questions and leave requirements_scope empty.',
      '',
      // The anti-hallucination rule. Mirrors the server-side validator in
      // doc-claims.ts, which rejects the document if this is ignored.
      'IMPLEMENTATION STATUS — the strictest rule here. Session titles and summaries describe what',
      'someone SET OUT TO DO. They are not evidence that it exists. Never write that something has',
      'been implemented, verified, shipped, completed or is working unless a session in the evidence',
      'below is marked "committed: yes". Where you are describing intent or work in flight, say',
      'planned, in progress, or not verified. A wrong "already built" sends a new teammate looking',
      'for code that is not there.',
      '',
      'GRADE EVERY SECTION with a "confidence" field:',
      '  "observed" — the evidence shows this happened, including a committed session where the',
      '               claim is that something is built. Only this grade may state completion.',
      '  "inferred" — a reasonable reading of the evidence, but not directly witnessed.',
      '  "unknown"  — the evidence does not cover this. Use it with an empty or brief body.',
      '',
      input.previousSections
        ? 'CURRENT REVISION — revise this document rather than starting over. Keep what is still' +
          ' true, update what the recent work changed, and preserve hard-won specifics:\n' +
          input.previousSections
        : 'There is no previous revision — this is the first draft.',
      '',
      'RECENT WORK AND EVIDENCE:',
      input.evidence,
      '',
      'Respond with ONLY a JSON object, no prose around it:',
      '{"sections": [{"key": "<section key>", "body": "<text>", "confidence": "observed|inferred|unknown"}, ...],',
      ' "changeNote": "<ONE line, under 25 words: what changed in this revision, or \'Initial draft\'>"}',
    ].join('\n');
  }

  /**
   * The decision-log prompt. Entries are append-only: the stored entries are
   * echoed back untouched and the server enforces that regardless of what the
   * model returns — a decision log that can rewrite its past is worthless.
   */
  buildDecisionsPrompt(input: DecisionsPromptInput): string {
    return [
      'You are maintaining the decision log of a software project. A decision is a CHOICE with a',
      'reason — an approach adopted, an alternative rejected, a scope call, a reversal — not a task',
      'that got done. The log exists so someone joining the project can learn why things are the',
      'way they are.',
      '',
      `The project is "${input.projectName}".`,
      '',
      DOC_GROUNDING_RULES,
      '',
      'EXISTING ENTRIES — echo these back VERBATIM, in the same order, changing nothing:',
      input.priorEntries,
      '',
      'RECENT WORK AND EVIDENCE:',
      input.evidence,
      '',
      'Append a new entry ONLY for a real decision the recent work shows. Each new entry:',
      '  date — YYYY-MM-DD, from the evidence timestamps of the sessions it came out of.',
      '  title — under 12 words, the decision itself ("store transcripts encrypted per org").',
      '  detail — 1-3 sentences: what was chosen, what it replaced or rejected, and why.',
      '  sessionIds — a subset of the session ids given in the evidence; never invent one.',
      'If the recent work shows no new decision, return the existing entries unchanged.',
      '',
      'Respond with ONLY a JSON object, no prose around it:',
      '{"entries": [{"date": "...", "title": "...", "detail": "...", "sessionIds": ["..."]}, ...],',
      ' "changeNote": "<ONE line, under 25 words: the decision(s) added, or \'No new decisions\'>"}',
    ].join('\n');
  }

  /**
   * Server-side generation — delegates to the report client's streamed path so
   * there is exactly one HTTP implementation. Only reachable when the story key
   * is configured; callers check `isConfigured()` first.
   */
  async generateJson(prompt: string, maxTokens: number): Promise<unknown> {
    return this.reportLlm.generateJson(prompt, maxTokens);
  }
}
