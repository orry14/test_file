import type { PrdConfidence, PrdSection } from '@ropeteam/contracts';

/**
 * Stops a generated PRD asserting that work is DONE when nothing in the
 * evidence says so.
 *
 * ── THE MEASURED FAILURE ───────────────────────────────────────────────────
 * The acceptance audit found the living PRD stating:
 *
 *   "Session-patch capabilities, including diff viewing, git comparison,
 *    uncommitted-change capture, direct-message authorization, and telemetry,
 *    have been implemented and verified."
 *
 * None of it existed — no module, no document type, no viewer, zero commits.
 * The claim was not a lie the model told out of nowhere: the evidence block is
 * built from session TITLES and SUMMARIES, which describe what someone set out
 * to do, and "implemented and verified" is a fluent paraphrase of a session
 * called "Ropeteam Collaboration Diff Viewer". Intent reads exactly like
 * completion once it is summarised twice.
 *
 * That matters more here than in most generated prose, because this document
 * exists to save a new joiner from asking. A wrong "already built" sends them
 * looking for code that is not there, and the freshness line tells them not to
 * conclude it is missing just because they cannot find it — so the document
 * actively defends its own error.
 *
 * ── THE RULE ───────────────────────────────────────────────────────────────
 * A completion claim requires witnessed completion. `committed: yes` in the
 * evidence is the only thing the server can treat as a witness — it is the one
 * signal produced by the member's own git rather than by a model summarising a
 * summary. No commits in evidence → no section may claim done.
 *
 * Deliberately NOT a general truthfulness check. It targets one narrow, high
 * cost, mechanically detectable failure: past-tense completion language. Vague
 * or thin prose is a quality problem and is handled by the prompt; a false
 * "already implemented" is a correctness problem and is handled here.
 */

/**
 * Past-tense completion language. Anchored on the phrasing that actually
 * appeared, plus its close variants.
 *
 * Word-boundary anchored so "implementation details" and "we are shipping"
 * (present progressive — describing work in flight) do not trip it. The target
 * is the assertion that something IS ALREADY the case.
 */
const COMPLETION_CLAIM =
  /\b(?:(?:have|has|had|is|are|was|were|been)\s+(?:been\s+)?(?:implemented|verified|shipped|delivered|completed|finished|released|deployed|validated|productionis[ez]d)|fully\s+(?:implemented|verified|working|supported|complete)|now\s+(?:complete|working|live|in\s+production)|already\s+(?:implemented|shipped|done|verified))\b/i;

/**
 * Language that hedges the same statement into an honest one. A section that
 * says "planned", "in progress" or "not verified" is describing a state rather
 * than asserting an outcome, and is exactly what the prompt asks for when the
 * evidence is thin.
 */
const HEDGED =
  /\b(?:planned|proposed|intended|in\s+progress|under\s+way|underway|not\s+yet|not\s+verified|unverified|unknown|no\s+evidence|appears?\s+to|seems?\s+to|reportedly)\b/i;

export interface ClaimCheckInput {
  sections: PrdSection[];
  /** True when at least one evidence session landed a commit. */
  hasCommittedEvidence: boolean;
}

export interface ClaimViolation {
  key: string;
  /** The offending phrase, for a message a human can act on. */
  phrase: string;
}

/**
 * Every section that asserts completion without a witness behind it.
 *
 * A section graded `unknown` may not claim anything is done regardless of the
 * evidence — that grade is the model's own statement that it does not know.
 */
export function unsupportedCompletionClaims(input: ClaimCheckInput): ClaimViolation[] {
  const out: ClaimViolation[] = [];
  for (const s of input.sections) {
    if (!s.body) continue;
    const grade: PrdConfidence = s.confidence ?? 'inferred';
    const witnessed = input.hasCommittedEvidence && grade === 'observed';
    if (witnessed) continue;

    // Check sentence by sentence: one hedged sentence must not launder an
    // unhedged claim elsewhere in the same section.
    for (const sentence of s.body.split(/(?<=[.!?])\s+/)) {
      const m = COMPLETION_CLAIM.exec(sentence);
      if (!m) continue;
      if (HEDGED.test(sentence)) continue;
      out.push({ key: s.key, phrase: m[0] });
      break;
    }
  }
  return out;
}

/** Sections whose declared grade the server refuses to accept. */
export function normalizeConfidence(value: unknown): PrdConfidence {
  return value === 'observed' || value === 'unknown' ? value : 'inferred';
}
