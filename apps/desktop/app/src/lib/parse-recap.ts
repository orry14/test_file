// Parses Sami's closing recap turn into structured check-in entries.
//
// Expected shape (see sami-instructions.js — this is a contract):
//   "Here's your check-in. Done: <x>. Today: <y>. Blockers: <z or none>. Wins: <w or none>."
//
// Label → Ropeteam check-in type:
//   Today    → doing    (what they're working on)
//   Done     → note     (what they finished)
//   Blockers → blocker
//   Wins     → win
//
// Robust to loose phrasing: labels are matched case-insensitively and each
// value runs up to the next known label. Values of "none"/empty are dropped.
// If nothing parses, returns { entries: [], matched: false } so the caller can
// fall back to saving the raw recap as a single note.

import { RECAP_MARKER } from './sami-instructions';

// Voice transcripts render apostrophes as typographic curly quotes (’ U+2019),
// while RECAP_MARKER is written with a straight ASCII apostrophe. An exact
// includes() then misses the recap turn and findRecapTurn falls back to the
// sign-off. Normalize apostrophe variants (and whitespace) on both sides so the
// marker matches regardless of how the transcript typeset the quote.
function normApostrophes(s: string) {
  return s.toLowerCase().replace(/[‘’′`´]/g, "'").replace(/\s+/g, ' ');
}

const LABELS = [
  { key: 'Done', type: 'note' },
  { key: 'Today', type: 'doing' },
  { key: 'Blockers?', type: 'blocker' },
  { key: 'Wins?', type: 'win' },
];

const ALL_LABELS_ALT = LABELS.map((l) => l.key).join('|');

function cleanValue(raw?: string) {
  if (!raw) return '';
  let v = raw.trim().replace(/\s+/g, ' ').trim();
  // Clip at the first sentence end so a trailing sign-off (or any chatter after
  // the last label) doesn't leak into the value.
  const m = v.match(/^(.*?[^\s])\.(?:\s|$)/);
  if (m) v = m[1];
  // drop leading/trailing punctuation
  v = v.replace(/^[\s.:,-]+/, '').replace(/[\s.:,-]+$/, '').trim();
  return v;
}

function isEmptyish(v: string) {
  const s = v.toLowerCase().trim();
  return !s || /^(none|nothing|n\/a|no)\b/.test(s);
}

// Returns { entries: [{type, text}], matched: boolean }
export function parseRecap(text?: string | null) {
  if (!text || typeof text !== 'string') return { entries: [], matched: false };

  const entries: { type: string; text: string }[] = [];
  for (const { key, type } of LABELS) {
    const re = new RegExp(`${key}\\s*:\\s*([\\s\\S]*?)(?=(?:${ALL_LABELS_ALT})\\s*:|$)`, 'i');
    const m = text.match(re);
    if (!m) continue;
    const value = cleanValue(m[1]);
    if (isEmptyish(value)) continue;
    // For "Done" keep a readable prefix so the note reads well in the feed.
    const finalText = type === 'note' ? `Done: ${value}` : value;
    entries.push({ type, text: finalText.slice(0, 4000) });
  }

  return { entries, matched: entries.length > 0 };
}

// Picks the recap turn out of a transcript (array of {role, text}). Prefers the
// last assistant turn containing the recap marker; otherwise the last assistant
// turn, but ONLY if the call got past the opening greeting — with just one
// assistant turn, that turn IS the greeting (nothing has been said back yet),
// and falling back to it saves Edo's own opening line as if it were the
// member's check-in content. No real recap exists yet in that case, so this
// returns null rather than guessing.
export function findRecapTurn(transcript?: { role: string; text?: string }[] | null) {
  if (!Array.isArray(transcript)) return null;
  const assistantTurns = transcript.filter((t) => t.role === 'assistant' && t.text);
  const marker = normApostrophes(RECAP_MARKER);
  const marked = [...assistantTurns].reverse()
    .find((t) => normApostrophes(t.text).includes(marker));
  if (marked) return marked.text;
  return assistantTurns.length > 1 ? assistantTurns[assistantTurns.length - 1].text : null;
}
