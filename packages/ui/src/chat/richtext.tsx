import React from 'react';

/**
 * Inline markdown for a chat body — bold, italic, inline code, strike. Emphasis
 * only: bodies are one-liners, and this ships to the web too, where the
 * desktop's openExternal link route does not exist, so links stay plain text.
 * React elements throughout, never dangerouslySetInnerHTML, so a message cannot
 * smuggle markup no matter what it holds.
 */
const INLINE_MAX = 4000;

// Mentions come first so `**@[Ada](id)**` matches the mention as one unit inside
// the bold, instead of splitMentions carving the body up before emphasis is seen.
const INLINE_RE = /(@\[[^\]]+\]\([^)]+\))|(`[^`\n]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|((?<![\w])_[^_\n]+_(?![\w]))|(~~[^~]+~~)/;
const MENTION_TOK = /^@\[([^\]]+)\]\(([^)]+)\)$/;

export type RenderInlineOpts = {
  mention?: (name: string, userId: string, key: string) => React.ReactNode;
};

export function renderInline(text: string, keyBase = 'i', opts?: RenderInlineOpts): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let rest = String(text ?? '');
  if (rest.length > INLINE_MAX) return [rest];
  let k = 0;
  while (rest) {
    const m = rest.match(INLINE_RE);
    const at = m?.index ?? -1;
    if (!m || at < 0) {
      out.push(rest);
      break;
    }
    if (at > 0) out.push(rest.slice(0, at));
    const tok = m[0];
    const key = `${keyBase}-${k++}`;
    if (m[1]) {
      const mt = tok.match(MENTION_TOK);
      out.push(opts?.mention && mt ? opts.mention(mt[1], mt[2], key) : `@${mt?.[1] ?? tok}`);
    } else if (m[2]) out.push(<code key={key} className="rounded bg-white/10 px-1 font-mono text-[0.85em]">{tok.slice(1, -1)}</code>);
    else if (m[3]) out.push(<strong key={key} className="font-semibold text-text-primary">{renderInline(tok.slice(2, -2), key, opts)}</strong>);
    else if (m[4] || m[5]) out.push(<em key={key} className="italic">{renderInline(tok.slice(1, -1), key, opts)}</em>);
    else if (m[6]) out.push(<s key={key} className="line-through">{renderInline(tok.slice(2, -2), key, opts)}</s>);
    rest = rest.slice(at + tok.length);
  }
  return out;
}

/** Drop the markers for a one-line preview — a truncated label reads better plain than as raw `**`. */
export function stripInline(text?: string | null): string {
  return String(text ?? '')
    .replace(/@\[([^\]]+)\]\(([^)]+)\)/g, '@$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(?<![\w])_([^_\n]+)_(?![\w])/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1');
}
