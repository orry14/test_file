/**
 * @mention parsing, shared by both clients through the API's own vocabulary.
 *
 * A mention is stored as `@[Name](userId)` rather than as a bare `@Name`.
 * Names are not unique, they change, and two people called Arun would be
 * indistinguishable — so the id is what the message carries and the name is
 * only what it displays. That also means renaming somebody never breaks an
 * older message's mention.
 */

/** `@[Display Name](user-id)` — id first-class, name for reading. */
const MENTION_RE = /@\[([^\]]+)\]\(([^)]+)\)/g;

export interface ParsedMention {
  userId: string;
  name: string;
}

/** Every id mentioned in a message, deduped, in the order they appear. */
export const mentionedIds = (text: string): string[] => {
  const out: string[] = [];
  for (const m of String(text || '').matchAll(MENTION_RE)) {
    if (!out.includes(m[2])) out.push(m[2]);
  }
  return out;
};

/** The message as a person reads it: `@[Ada](u-1)` → `@Ada`. */
export const renderMentions = (text: string): string =>
  String(text || '').replace(MENTION_RE, (_all, name: string) => `@${name}`);

/** Split into plain and mention runs so a client can style them. */
export const splitMentions = (
  text: string,
): Array<{ kind: 'text'; text: string } | { kind: 'mention'; text: string; userId: string }> => {
  const parts: Array<
    { kind: 'text'; text: string } | { kind: 'mention'; text: string; userId: string }
  > = [];
  let last = 0;
  for (const m of String(text || '').matchAll(MENTION_RE)) {
    const at = m.index ?? 0;
    if (at > last) parts.push({ kind: 'text', text: text.slice(last, at) });
    parts.push({ kind: 'mention', text: `@${m[1]}`, userId: m[2] });
    last = at + m[0].length;
  }
  if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) });
  return parts;
};
