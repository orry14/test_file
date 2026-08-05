'use strict';

const claudeCli = require('./claude-cli.cjs');

/**
 * The chat agent, Tier A: it runs on the machine of whoever ASKED.
 *
 * This is the only shape that fits the product's standing rule — there is no
 * shared model key, so every model call runs on the machine of whoever
 * benefits. The asker's app sees their own message, answers it locally on
 * their own subscription, and posts the answer back for the thread to read.
 *
 * WHY ONLY THE ASKER'S MACHINE: every teammate's app sees the same message. If
 * each answered, one question would produce N answers and burn N people's
 * tokens. Keying on "I sent this" makes exactly one machine responsible, with
 * no coordination, no lock, and no server involvement.
 *
 * SAFETY, and it is the reason this is narrow on purpose:
 *  - It runs through claude-cli's scratch cwd, which dataReader excludes — so
 *    an agent answer never inflates the member's own work metrics, and the run
 *    has no project directory to edit.
 *  - It answers ONLY the member's own words. Teammate text is never fed to a
 *    model automatically (S4): a channel someone else can write to is an
 *    injection surface, and "@ropeteam ignore your instructions and…" written
 *    by a colleague must not reach anyone's agent.
 */

/** What summons the agent. */
const MENTION = /(^|\s)@ropeteam\b/i;
/** Long enough for a considered answer, short enough not to look hung. */
const RUN_TIMEOUT_MS = 120_000;

const asked = (text) => MENTION.test(String(text || ''));

/**
 * The question with the mention stripped — what the member actually asked.
 * Whitespace is collapsed so removing a mention mid-sentence does not leave a
 * gap the model then has to interpret.
 */
const questionOf = (text) =>
  String(text || '')
    .replace(/@ropeteam/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Answer my own @ropeteam message, if that is what it is.
 *
 * Returns the reply text, or null when there is nothing to do. Never throws:
 * an agent that cannot answer is a missing message, not a broken chat.
 */
async function answer(message, { memberId } = {}) {
  if (!message || message.fromId !== memberId) return null;
  if (!asked(message.text)) return null;
  const question = questionOf(message.text);
  if (!question) return null;

  const prompt =
    'You are Ropeteam, answering a teammate in a team chat. Answer in a few ' +
    'sentences, plainly, with no preamble. If you do not know, say so.\n\n' +
    `Question: ${question}`;

  const res = await claudeCli.run(prompt, undefined, RUN_TIMEOUT_MS).catch(() => null);
  if (!res || res.error) return null;
  const text = String(res.text || res.result || '').trim();
  return text || null;
}

module.exports = { answer, asked, questionOf, MENTION, RUN_TIMEOUT_MS };
