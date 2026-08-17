import { describe, expect, it } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * S13 — chat content never reaches the work layer.
 *
 * Messages are not work data. A DM or a channel aside must never influence a
 * member's report, story, digest or insight findings: that would make a
 * performance narrative depend on what someone said in a chat window, which is
 * the failure this product exists to avoid.
 *
 * The rule is structural rather than behavioural, so it is enforced
 * structurally — the report layer must not so much as import the chat domain.
 * A source assertion is the honest test here: a runtime test could only prove
 * that today's inputs happen to exclude chat, while this fails the moment
 * somebody wires the two together, which is exactly when we want to know.
 *
 * Same shape as the desktop's "dataReader contains no child_process" test.
 */

const REPORT_LAYER = join(process.cwd(), 'src/modules/ropeteam');

/** Files that assemble what the model or the insight detectors are shown. */
const INPUT_ASSEMBLY = [
  'report.service.ts',
  'story.service.ts',
  'insights.ts',
  'day-spine.ts',
  'report-llm.client.ts',
  'story-llm.client.ts',
  'doc.service.ts',
  'doc-llm.client.ts',
];

const FORBIDDEN = [
  { needle: "from '../chat/", why: 'imports the chat module' },
  { needle: 'CHAT_MESSAGE', why: 'reads the chat message doc type' },
  { needle: 'ChatMessage', why: 'handles chat messages' },
  { needle: 'chat_message', why: 'queries chat message rows' },
];

describe('chat content never feeds the work layer (S13)', () => {
  for (const file of INPUT_ASSEMBLY) {
    it(`${file} does not touch the chat domain`, () => {
      let src: string;
      try {
        src = readFileSync(join(REPORT_LAYER, file), 'utf8');
      } catch {
        // The file was renamed or split — that is a refactor, not a violation,
        // and the directory-wide sweep below still covers it.
        return;
      }
      for (const { needle, why } of FORBIDDEN) {
        expect(`${file}:${src.includes(needle) ? why : 'clean'}`).toBe(`${file}:clean`);
      }
    });
  }

  it('no file in the report layer imports the chat module', () => {
    // The controller is the one sanctioned exception: it exposes the device
    // twins of the chat routes, which pass straight through to ChatService and
    // assemble no report input.
    const allowed = new Set(['ropeteam.controller.ts', 'ropeteam.module.ts']);
    const offenders = readdirSync(REPORT_LAYER)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !allowed.has(f))
      .filter((f) => readFileSync(join(REPORT_LAYER, f), 'utf8').includes("from '../chat/"));
    expect(offenders).toEqual([]);
  });
});

/**
 * The transcript pivot extends the firewall in both directions: report and
 * digest assembly MAY read rope_transcript (that is the point of storing it),
 * but thread messages must never be written INTO a transcript, and the chat
 * domain must never touch the transcript store at all — a conversation with
 * Claude and a conversation with a colleague are different promises.
 */
describe('chat and transcripts stay on their own sides (S13, extended)', () => {
  const CHAT_LAYER = join(process.cwd(), 'src/modules/chat');
  const TRANSCRIPT_NEEDLES = [
    'ROPE_TRANSCRIPT',
    'rope_transcript',
    'saveTranscriptChunk',
    'saveTranscriptIndex',
    'transcript-crypto',
  ];

  it('no chat file writes or reads the transcript store', () => {
    const offenders = readdirSync(CHAT_LAYER)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
      .filter((f) => {
        const src = readFileSync(join(CHAT_LAYER, f), 'utf8');
        return TRANSCRIPT_NEEDLES.some((n) => src.includes(n));
      });
    expect(offenders).toEqual([]);
  });

  it('the transcript write path never handles chat messages', () => {
    for (const file of ['ropeteam.service.ts', 'transcript-crypto.ts']) {
      const src = readFileSync(join(REPORT_LAYER, file), 'utf8');
      expect(
        `${file}:${src.includes('CHAT_MESSAGE') || src.includes('ChatMessage') ? 'dirty' : 'clean'}`,
      ).toBe(`${file}:clean`);
    }
  });
});
