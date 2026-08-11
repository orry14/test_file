/**
 * Domain events the report layer emits.
 *
 * The report layer must not import the chat module — a spec enforces it (S13:
 * chat content never feeds the work layer). The rule is about the DIRECTION of
 * knowledge, and an import is the mechanism by which the wrong direction would
 * start, so "the digest announces itself in a channel" cannot be a call into
 * chat. It is an event: the report layer says what happened and knows nothing
 * about who listens.
 */
export const REPORT_EVENTS = {
  /** A team digest was written for a window. */
  DIGEST_SAVED: 'digest.saved',
} as const;

export interface DigestSavedEvent {
  orgId: string;
  windowFrom: string;
  /** The digest's own opening line — already computed, never regenerated. */
  headline: string;
}
