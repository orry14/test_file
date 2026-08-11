/**
 * @mention helpers — the same wire format the API and the web use.
 *
 * `@[Name](userId)`: names are not unique and change, so the id is what a
 * message carries and the name is only what it displays.
 */
const MENTION_RE = /@\[([^\]]+)\]\(([^)]+)\)/g;

export function splitMentions(text: string) {
  const parts: { kind: 'text' | 'mention'; text: string; userId?: string }[] = [];
  let last = 0;
  for (const m of String(text || '').matchAll(MENTION_RE)) {
    const at = m.index ?? 0;
    if (at > last) parts.push({ kind: 'text', text: text.slice(last, at) });
    parts.push({ kind: 'mention', text: `@${m[1]}`, userId: m[2] });
    last = at + m[0].length;
  }
  if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) });
  return parts;
}

/** The `@partial` being typed at the caret, or null. */
export function activeMentionQuery(text: string, caret: number) {
  const upto = String(text || '').slice(0, caret);
  const at = upto.lastIndexOf('@');
  if (at < 0) return null;
  // Only when the @ starts a word, so an email never opens the picker.
  if (at > 0 && !/\s/.test(upto[at - 1])) return null;
  const frag = upto.slice(at + 1);
  if (/[\s[\]()]/.test(frag)) return null;
  return frag;
}

/** Replace the `@partial` at the caret with a completed mention. */
export function applyMention(text: string, caret: number, name: string, userId: string) {
  const upto = String(text || '').slice(0, caret);
  const at = upto.lastIndexOf('@');
  if (at < 0) return { text, caret };
  const before = text.slice(0, at);
  const after = text.slice(caret);
  const token = `@[${name}](${userId}) `;
  return { text: `${before}${token}${after}`, caret: before.length + token.length };
}
