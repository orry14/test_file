'use strict';

// The caption a build shot carries off the machine. Ledger captions used to
// embed the sub-task's own prompt and the raw command line — Tier-1 payloads
// carry neither, so the caption is rebuilt from the one safe detail: the
// whitelisted build phrase. Anything else in the stored caption is dropped.

const BUILD_RE = /\b(vite build|npm run build|npm run dev|yarn (?:build|dev)|pnpm (?:build|dev)|electron-builder|next (?:build|dev)|webpack|tsc -b|cargo build|xcodebuild)\b/i;

function safeShotCaption(text) {
  const m = BUILD_RE.exec(String(text || ''));
  return m ? `Built via \`${m[1]}\`` : undefined;
}

module.exports = { BUILD_RE, safeShotCaption };
