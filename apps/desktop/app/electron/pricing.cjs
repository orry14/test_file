'use strict';

// Anthropic published pricing, USD per 1M tokens (input / output base rates).
// Cache writes bill at 1.25x base input (5-minute TTL) or 2x (1-hour TTL).
// Cache reads bill at 0.1x base input.
// Source: Anthropic model pricing (Opus 4.x $5/$25, Sonnet $3/$15, Haiku $1/$5, Fable/Mythos $10/$50).

const MODEL_PRICES = [
  { match: /fable|mythos/i, label: 'Claude Fable/Mythos 5', input: 10, output: 50 },
  { match: /opus/i,         label: 'Claude Opus',           input: 5,  output: 25 },
  { match: /sonnet/i,       label: 'Claude Sonnet',         input: 3,  output: 15 },
  { match: /haiku/i,        label: 'Claude Haiku',          input: 1,  output: 5  },
];

// Friendlier display names for the exact model ids Claude Code writes.
const MODEL_DISPLAY = {
  'claude-opus-4-8': 'Opus 4.8',
  'claude-opus-4-7': 'Opus 4.7',
  'claude-opus-4-6': 'Opus 4.6',
  'claude-opus-4-5': 'Opus 4.5',
  'claude-sonnet-4-6': 'Sonnet 4.6',
  'claude-sonnet-4-5': 'Sonnet 4.5',
  'claude-haiku-4-5': 'Haiku 4.5',
  'claude-fable-5': 'Fable 5',
};

const CACHE_WRITE_5M_MULT = 1.25;
const CACHE_WRITE_1H_MULT = 2.0;
const CACHE_READ_MULT = 0.1;

function rateFor(model) {
  if (!model) return { input: 0, output: 0, label: 'Unknown' };
  const id = String(model);
  for (const p of MODEL_PRICES) {
    if (p.match.test(id)) return p;
  }
  return { input: 0, output: 0, label: 'Unknown' };
}

function displayName(model) {
  if (!model) return 'Unknown';
  const id = String(model);
  if (MODEL_DISPLAY[id]) return MODEL_DISPLAY[id];
  // Strip a trailing date suffix (e.g. -20251001) then retry the lookup.
  const canonical = id.replace(/-\d{8}$/, '');
  if (MODEL_DISPLAY[canonical]) return MODEL_DISPLAY[canonical];
  return canonical.replace(/^claude-/, '');
}

// Compute USD cost for a single usage record.
// rec: { model, input, output, cacheWrite5m, cacheWrite1h, cacheRead }
function costOf(rec) {
  const r = rateFor(rec.model);
  const inRate = r.input / 1e6;
  const outRate = r.output / 1e6;
  const c =
    (rec.input || 0) * inRate +
    (rec.output || 0) * outRate +
    (rec.cacheWrite5m || 0) * inRate * CACHE_WRITE_5M_MULT +
    (rec.cacheWrite1h || 0) * inRate * CACHE_WRITE_1H_MULT +
    (rec.cacheRead || 0) * inRate * CACHE_READ_MULT;
  return c;
}

module.exports = { rateFor, displayName, costOf, MODEL_PRICES };
