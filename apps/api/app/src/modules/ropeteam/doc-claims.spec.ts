import { describe, expect, it } from '@jest/globals';
import { PRD_SECTIONS } from '@ropeteam/contracts';
import type { PrdConfidence, PrdSection } from '@ropeteam/contracts';
import { normalizeConfidence, unsupportedCompletionClaims } from './doc-claims.js';

/**
 * THE FALSE "ALREADY IMPLEMENTED" CLAIM — regression tests.
 *
 * The acceptance audit found the living PRD for this very repository asserting
 * that session-patch capabilities "have been implemented and verified". No such
 * code existed: no module, no document type, no viewer, zero commits. The claim
 * came from session titles like "Ropeteam Collaboration Diff Viewer" — a
 * description of intent, summarised twice, arriving as completed fact.
 *
 * These pin the shape of that failure rather than the literal sentence, so a
 * paraphrase of it cannot slip through.
 */

const section = (key: string, body: string, confidence?: PrdConfidence): PrdSection =>
  ({ key, title: key, body, confidence }) as PrdSection;

describe('unsupportedCompletionClaims', () => {
  it('REJECTS the exact sentence the audit found, with no committed evidence', () => {
    const body =
      'Session-patch capabilities, including diff viewing, git comparison, uncommitted-change ' +
      'capture, direct-message authorization, and telemetry, have been implemented and verified.';
    const found = unsupportedCompletionClaims({
      sections: [section('current_state', body, 'observed')],
      hasCommittedEvidence: false,
    });
    expect(found).toHaveLength(1);
    expect(found[0].key).toBe('current_state');
  });

  it('rejects the same claim when the model grades it `inferred`, even WITH commits', () => {
    // A grade the model chose does not license a claim on its own. Both must
    // hold: witnessed evidence AND the model asserting it observed it.
    const found = unsupportedCompletionClaims({
      sections: [section('current_state', 'The diff viewer has been implemented.', 'inferred')],
      hasCommittedEvidence: true,
    });
    expect(found).toHaveLength(1);
  });

  it('rejects an ungraded section — the default is never the permissive one', () => {
    const found = unsupportedCompletionClaims({
      sections: [section('current_state', 'Telemetry has been shipped.')],
      hasCommittedEvidence: true,
    });
    expect(found).toHaveLength(1);
  });

  it('ACCEPTS a completion claim that is both observed and witnessed by a commit', () => {
    const found = unsupportedCompletionClaims({
      sections: [section('current_state', 'The device-signed sync has been implemented.', 'observed')],
      hasCommittedEvidence: true,
    });
    expect(found).toEqual([]);
  });

  it('accepts the same work described honestly as in progress', () => {
    for (const body of [
      'Session-patch capabilities are planned; nothing has been built yet.',
      'Diff viewing is in progress and not verified.',
      'A session-patch viewer is proposed. It appears to be the next step.',
    ]) {
      expect(
        unsupportedCompletionClaims({
          sections: [section('current_state', body, 'inferred')],
          hasCommittedEvidence: false,
        }),
      ).toEqual([]);
    }
  });

  it('catches paraphrases of the same assertion, not just the literal wording', () => {
    for (const body of [
      'The viewer is fully implemented.',
      'Telemetry was delivered last week.',
      'These capabilities are now complete.',
      'Direct-message authorization has already shipped.',
      'The feature was validated end to end.',
      'Git comparison is now in production.',
    ]) {
      const found = unsupportedCompletionClaims({
        sections: [section('current_state', body, 'observed')],
        hasCommittedEvidence: false,
      });
      expect({ body, count: found.length }).toEqual({ body, count: 1 });
    }
  });

  it('one hedged sentence cannot launder an unhedged claim beside it', () => {
    const body =
      'Session patches are planned and not verified. The diff viewer has been implemented.';
    const found = unsupportedCompletionClaims({
      sections: [section('current_state', body, 'observed')],
      hasCommittedEvidence: false,
    });
    expect(found).toHaveLength(1);
  });

  it('does not fire on ordinary prose that merely mentions implementation', () => {
    for (const body of [
      'Implementation details live in the desktop layer.',
      'The team is shipping weekly.',
      'This section describes the intended implementation approach.',
      'Verification is handled by the existing test suite.',
    ]) {
      const found = unsupportedCompletionClaims({
        sections: [section('current_state', body, 'inferred')],
        hasCommittedEvidence: false,
      });
      expect({ body, count: found.length }).toEqual({ body, count: 0 });
    }
  });

  it('an empty section can never be a violation', () => {
    expect(
      unsupportedCompletionClaims({
        sections: PRD_SECTIONS.map((s) => section(s.key, '', 'unknown')),
        hasCommittedEvidence: false,
      }),
    ).toEqual([]);
  });
});

describe('normalizeConfidence', () => {
  it('accepts only the three real grades, and defaults to the cautious one', () => {
    expect(normalizeConfidence('observed')).toBe('observed');
    expect(normalizeConfidence('unknown')).toBe('unknown');
    expect(normalizeConfidence('inferred')).toBe('inferred');
    // Anything the model invents falls back to `inferred` — never `observed`,
    // which is the only grade that can license a completion claim.
    for (const junk of ['certain', 'high', '', null, undefined, 42, {}]) {
      expect(normalizeConfidence(junk)).toBe('inferred');
    }
  });
});
