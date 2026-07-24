// Scripted stand-in for the digital twin's conversation model. In production the twin
// is an LLM with cross-conversation memory (FR-1.1/FR-1.3); here we drive a short, staged
// end-of-day exchange (FR-2.1) pre-filled from ingested work (FR-2.4).
import type { IngestSource } from '@appTypes/models';

export interface TwinScript {
  /** First message: greets + confirms the auto-ingested summary (FR-2.4). */
  opening: string;
  /** Twin's reply after each member turn, in order. */
  replies: string[];
  /** Fallback once the scripted exchange is complete. */
  closing: string;
  /** Suggested quick replies per stage (index aligns with turns taken). */
  suggestions: string[][];
}

interface TwinContext {
  firstName: string;
  leaderFirstName: string;
  task: string;
  source: IngestSource;
}

export const buildTwinScript = ({ firstName, leaderFirstName, task, source }: TwinContext): TwinScript => {
  const via = source === 'Check-in' ? '' : `via ${source}, `;
  return {
    opening:
      `Hey ${firstName}, wrapping up for the day? I already pulled your work — ${via}it looks like you were on “${task}”. ` +
      `Did that go the way you expected, or should I adjust the summary?`,
    replies: [
      `Got it — I’ll log that as today’s progress. Anything blocking you or slowing you down right now? Even a small thing counts.`,
      `Thanks for flagging that. Is there anything you’d want ${leaderFirstName} to weigh in on, or someone you’re waiting on?`,
      `Perfect. Here’s your check-in: I’ve logged your progress, captured your blockers, and created a couple of action items for tomorrow. ` +
        `Your status on the team dashboard is updated — have a good evening.`,
    ],
    closing: `You’re all set for today — everything’s logged. Rest up, and I’ll check in again tomorrow.`,
    suggestions: [
      ['Yep, that’s accurate', 'Mostly — let me add something'],
      ['Nothing’s blocking me', 'I’m blocked on a review'],
      [`Nothing for ${leaderFirstName} today`, `Yes — I need ${leaderFirstName}’s input`],
    ],
  };
};

let seq = 0;
/** Monotonic id for chat messages (avoids depending on wall-clock time). */
export const nextMessageId = (): string => `m-${seq++}`;
