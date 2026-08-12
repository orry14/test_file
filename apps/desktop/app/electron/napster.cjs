'use strict';

// Minimal Napster Companion API client — just enough to open a live
// connection for a practice call with Sami. Ported from the avatar vendor's
// sales-coach worker (createConnection). The renderer never sees the API key;
// it stays in the main process and is read from local settings.

// Chromium's network stack, not Node's — it honours the system proxy and the
// keychain's root certificates, which is exactly what the timeout note below
// is about. Node ignores both and dies as a bare "fetch failed".
const { net } = require('electron');

const BASE = 'https://companion-api.napster.com';

function headers(apiKey) {
  return { 'X-Api-Key': apiKey };
}

// fetch() with a hard timeout. Without this, a network that silently drops
// packets (VPN / corporate firewall / proxy blocking realtime traffic) leaves
// the promise pending forever — the check-in avatar then hangs on its spinner
// with no error. AbortError is surfaced as a clear, user-actionable message.
async function fetchT(url, opts = {}, ms = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await net.fetch(url, { ...opts, signal: ctrl.signal });
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw new Error('Connection timed out — the network is blocking realtime traffic (VPN, firewall, or proxy). Try another network.');
    }
    throw e;
  } finally {
    clearTimeout(t);
  }
}

async function jsonOrThrow(r, label) {
  const text = await r.text();
  let body = text;
  try { body = JSON.parse(text); } catch { /* keep raw text */ }
  if (!r.ok) {
    const detail = typeof body === 'string' ? body : JSON.stringify(body);
    throw new Error(`${label} ${r.status}: ${detail}`);
  }
  return body;
}

// Open a realtime connection to a companion and return the short-lived token
// the renderer SDK uses to join the call. `input` mirrors the vendor reference shape:
//   { companionId, voiceId?, instructions?, temperature?, externalClientId,
//     language?, knowledgeBaseId? }
async function createConnection(apiKey, input) {
  if (!apiKey) throw new Error('Napster API key is not set. Add it in Settings.');
  if (!input || !input.companionId) throw new Error('companionId is required.');

  const body = {
    companionId: input.companionId,
    providerConfig: {
      type: 'azureOpenAI',
      // Only pin a voice when one was configured — omitted means the
      // companion's own default voice.
      ...(input.voiceId ? { voiceId: input.voiceId } : {}),
      useGreenVideo: false,
      settings: {
        instructions: input.instructions,
        temperature: input.temperature ?? 0.7,
        turnDetection: {
          threshold: 0.5,
          prefix_padding_ms: 300,
          silence_duration_ms: 600,
        },
        input_audio_noise_reduction: { type: 'nearField' },
      },
    },
    language: input.language ?? 'en',
    externalClientId: String(input.externalClientId || 'ropeteam').slice(0, 32),
    tags: { app: 'ropeteam-practice-call' },
  };
  if (input.knowledgeBaseId) body.knowledgeBaseId = input.knowledgeBaseId;

  const r = await fetchT(`${BASE}/public/connections`, {
    method: 'POST',
    headers: { ...headers(apiKey), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await jsonOrThrow(r, 'POST /public/connections');
  console.log('[napster] createConnection ok — response keys:', Object.keys(data || {}),
    '| hasToken:', !!data?.token,
    '| tokenLen:', data?.token ? String(data.token).length : 0,
    '| connectionId:', data?.connection?.id ?? '(none)');
  return { token: data.token, sessionId: data.connection?.id ?? '' };
}

// List the companions this API key can actually call — both the account's own
// custom companions and Napster's stock companions. These IDs (unlike raw
// avatar/catalog IDs) are valid for createConnection.
async function listCompanions(apiKey) {
  if (!apiKey) throw new Error('Napster API key is not set. Add it in Settings.');
  const out = [];
  try {
    const r = await fetchT(`${BASE}/public/companions?pageSize=100`, { headers: headers(apiKey) });
    const body = await jsonOrThrow(r, 'GET /public/companions');
    for (const item of body.items ?? []) out.push({ ...item, source: 'custom' });
  } catch (e) {
    console.warn('[napster] list custom failed:', e?.message ?? e);
  }
  try {
    const r = await fetchT(`${BASE}/public/napster-companions?pageSize=60`, { headers: headers(apiKey) });
    const body = await jsonOrThrow(r, 'GET /public/napster-companions');
    for (const item of body.items ?? []) out.push({ ...item, source: 'stock' });
  } catch (e) {
    console.warn('[napster] list stock failed:', e?.message ?? e);
  }
  // Normalize to a compact shape for the picker.
  return out.map((c) => ({
    id: c.id,
    name: [c.firstName, c.lastName].filter(Boolean).join(' ').trim()
      || c.name || c.displayName || '(unnamed)',
    source: c.source,
    gender: c.gender || '',
    previewUrl: c.previewUrl || '',
  })).filter((c) => c.id);
}

module.exports = { createConnection, listCompanions };
