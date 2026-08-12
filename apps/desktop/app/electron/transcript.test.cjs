'use strict';

// Run: npm run test:transcript
//
// The Tier-2 pipeline's promises, pinned: code ships but secrets never;
// thinking blocks, tool calls and tool results never serialize; nothing
// uploads without org + member consent, never for sessions started before
// the member accepted, never for private sessions, never mid-session.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-transcript-'));
process.env.CLAUDE_CONFIG_DIR = tmp;
const projDir = path.join(tmp, 'projects', '-Users-x-repo');
fs.mkdirSync(projDir, { recursive: true });

const transcript = require('./transcript.cjs');
transcript.init(tmp);

const line = (obj) => JSON.stringify(obj);
const SID = 'aaaa-bbbb-cccc';

const FIXTURE = [
  line({
    uuid: 'u1',
    type: 'user',
    timestamp: '2026-08-12T09:00:00.000Z',
    message: { role: 'user', content: 'fix the login flow, key is sk-ant-api03-abcdefghijklmnop1234' },
  }),
  line({
    uuid: 'a1',
    type: 'assistant',
    timestamp: '2026-08-12T09:00:10.000Z',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'secret internal reasoning about the user' },
        { type: 'text', text: 'Fixed. The guard now reads:\n```ts\nconst ok = verifyGuard(req);\nif (!ok) throw new Error("missing");\n```\nAlso note: token = sk-live-supersecret999999 was in the old code.' },
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'curl -H "Authorization: Bearer sk-live-supersecret999999"' } },
      ],
    },
  }),
  line({
    uuid: 'tr1',
    type: 'user',
    timestamp: '2026-08-12T09:00:20.000Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'PASSWORD=hunter2hunter2' }] },
  }),
  line({
    uuid: 'sc1',
    type: 'assistant',
    isSidechain: true,
    timestamp: '2026-08-12T09:00:30.000Z',
    message: { role: 'assistant', content: [{ type: 'text', text: 'subagent internal text' }] },
  }),
].join('\n');

fs.writeFileSync(path.join(projDir, `${SID}.jsonl`), FIXTURE);

test('turns keep the conversation and the code, never the secrets', () => {
  const { turns } = transcript.readTurns(SID);
  assert.deepStrictEqual(turns.map((t) => [t.uuid, t.role]), [['u1', 'user'], ['a1', 'assistant']]);
  const all = JSON.stringify(turns);
  assert.ok(turns[1].text.includes('```ts'), 'code fence should survive');
  assert.ok(turns[1].text.includes('verifyGuard(req)'), 'code itself should survive');
  // A key=value shape inside prose or code redacts — a false positive strips
  // one line's value; a false negative ships a credential. More, never less.
  assert.ok(!all.includes('sk-ant-api03-abcdefghijklmnop1234'), 'vendor key leaked');
  assert.ok(!all.includes('secret internal reasoning'), 'thinking block serialized');
  assert.ok(!all.includes('sk-live-supersecret999999'), 'tool input serialized');
  assert.ok(!all.includes('hunter2'), 'tool result serialized');
  assert.ok(!all.includes('subagent internal'), 'sidechain serialized');
});

test('a session id never becomes a path fragment', () => {
  assert.strictEqual(transcript.findSessionFile('../../etc/passwd'), null);
});

const RECENT = new Date(Date.now() - 20 * 60e3).toISOString();
const session = (over = {}) => ({
  id: SID,
  project: 'repo',
  projectName: 'repo',
  firstTs: '2026-08-12T08:00:00.000Z',
  lastTs: RECENT,
  agentKind: 'main',
  ...over,
});
const CONSENTED = {
  transcriptConsentAt: '2026-08-01T00:00:00.000Z',
  sync: { transcriptSync: true },
};

test('nothing uploads without the org knob AND the member consent', () => {
  assert.strictEqual(transcript.buildTranscriptBatch([session()], new Set(), null), null);
  assert.strictEqual(
    transcript.buildTranscriptBatch([session()], new Set(), { sync: { transcriptSync: true } }),
    null,
  );
  assert.strictEqual(
    transcript.buildTranscriptBatch([session()], new Set(), {
      transcriptConsentAt: '2026-08-01T00:00:00.000Z',
      sync: { transcriptSync: false },
    }),
    null,
  );
});

test('the consent floor holds — sessions started before acceptance never upload', () => {
  const old = session({ firstTs: '2026-07-20T00:00:00.000Z' });
  assert.strictEqual(transcript.buildTranscriptBatch([old], new Set(), CONSENTED), null);
});

test('a private session ships nothing, and a live one waits for the idle window', () => {
  assert.strictEqual(
    transcript.buildTranscriptBatch([session()], new Set([SID]), CONSENTED),
    null,
  );
  const live = session({ lastTs: new Date().toISOString() });
  assert.strictEqual(transcript.buildTranscriptBatch([live], new Set(), CONSENTED), null);
});

test('an eligible session ships its turns once, then the cursor holds', () => {
  const body = transcript.buildTranscriptBatch([session()], new Set(), CONSENTED);
  assert.ok(body);
  assert.strictEqual(body.consentAt, CONSENTED.transcriptConsentAt);
  assert.strictEqual(body.sessions[0].sessionId, SID);
  assert.strictEqual(body.sessions[0].turns.length, 2);
  transcript.commitTranscriptBatch(body);
  assert.strictEqual(transcript.buildTranscriptBatch([session()], new Set(), CONSENTED), null);
});
