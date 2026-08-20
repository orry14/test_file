'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const mcp = require('./mcp-context.cjs');
const contextClient = require('./context-client.cjs');

/**
 * THE OWN-MACHINE / OWN-SUBSCRIPTION RULE, pinned structurally.
 *
 * The product promise is that Person B's Claude runs on Person B's machine
 * under Person B's own subscription, and that Ropeteam supplies CONTEXT only.
 * Ropeteam must never execute Claude on someone else's behalf and must never
 * carry anyone's Anthropic credential.
 *
 * ── WHAT THESE TESTS CAN AND CANNOT PROVE ──────────────────────────────────
 * They prove the ABSENCE OF A MECHANISM: no code path in the Collab surface
 * spawns a process, opens a socket, or reads an Anthropic credential; the MCP
 * tools return text and nothing else; and no argument a model supplies can
 * reach a shell.
 *
 * They CANNOT prove that two humans used two different Anthropic accounts.
 * That is a property of two machines and two logins, not of this repository,
 * and no automated test in any repo can establish it. Verifying it requires a
 * second machine with a second account. Anywhere that distinction matters, the
 * honest verdict is UNTESTED — not PASS.
 */

const SRC = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');

/** The modules that make up the collaborator-facing Collab surface. */
const COLLAB_SURFACE = ['mcp-context.cjs', 'context-client.cjs', 'mcp-stdio.cjs'];

test('no Collab module reads or forwards an Anthropic credential', () => {
  // The app does hold `settings.anthropicKey` for its own local Claude CLI use
  // (claude-cli.cjs). The rule is that it never reaches the Collab path, so a
  // collaborator's context read can never carry the owner's key.
  const FORBIDDEN = /ANTHROPIC_API_KEY|anthropicKey|CLAUDE_API_KEY|sk-ant-/;
  for (const f of COLLAB_SURFACE) {
    assert.ok(!FORBIDDEN.test(SRC(f)), `${f} must not touch an Anthropic credential`);
  }
});

test('no Collab module can spawn a process or open a socket', () => {
  // Remote execution needs a way to run something. There isn't one here.
  const FORBIDDEN = [
    'child_process',
    'execFile(',
    'spawn(',
    'execSync(',
    'require("net")',
    "require('net')",
    'WebSocket',
  ];
  for (const f of COLLAB_SURFACE) {
    const src = SRC(f);
    for (const bad of FORBIDDEN) {
      assert.ok(!src.includes(bad), `${f} must not reference ${bad} — that is an execution path`);
    }
  }
});

test('every MCP tool returns text content and nothing executable', async () => {
  const stubs = {
    getProjectContext: async () => ({
      ok: true,
      projectKey: 'atlas',
      projectName: 'atlas',
      prd: { rev: 1, status: 'draft', sections: [], sectionsClipped: false },
      decisions: { count: 0, recent: [] },
    }),
    getProjectDecisions: async () => ({
      ok: true,
      projectKey: 'atlas',
      projectName: 'atlas',
      revision: 1,
      entries: [],
      returned: 0,
      total: 0,
      totalUnfiltered: 0,
      offset: 0,
    }),
    getPathKnowledge: async () => ({
      ok: true,
      projectName: 'atlas',
      path: 'src/a.ts',
      available: true,
      people: [],
    }),
    getProjectCommits: async () => ({ ok: true, commits: [] }),
    getMyOverlaps: async () => ({ ok: true, overlaps: [] }),
    getProjectList: async () => ({ ok: true, mine: [], discoverable: [] }),
    requestProjectAccess: async () => ({ ok: true, projectKey: 'atlas', status: 'requested' }),
    getRecentChanges: async () => ({
      ok: true, projectKey: 'atlas', projectName: 'atlas', workDetail: true, commits: [], inProgress: [],
    }),
    getWorkAttribution: async () => ({
      ok: true, projectKey: 'atlas', projectName: 'atlas', workDetail: true,
      feature: { matched: false, members: [], decisions: [], sessionsMatched: 0 },
    }),
  };
  const saved = {};
  for (const k of Object.keys(stubs)) {
    saved[k] = contextClient[k];
    contextClient[k] = stubs[k];
  }
  try {
    for (const t of mcp.tools()) {
      const res = await t.handler({ projectKey: 'atlas', path: 'src/a.ts' }, {});
      assert.ok(Array.isArray(res.content), `${t.name} must return a content array`);
      for (const part of res.content) {
        assert.strictEqual(
          part.type,
          'text',
          `${t.name} returned a "${part.type}" part — only text may cross this boundary`,
        );
        assert.strictEqual(typeof part.text, 'string');
      }
      // No tool may hand back anything the host would act on rather than read.
      for (const key of ['isError', 'command', 'exec', 'run', 'script']) {
        assert.ok(!(key in res) || key === 'isError', `${t.name} returned an actionable key: ${key}`);
      }
    }
  } finally {
    for (const k of Object.keys(saved)) contextClient[k] = saved[k];
  }
});

test('the stdio bridge is a context server, not a runner', () => {
  const src = SRC('mcp-stdio.cjs');
  // It may connect a stdio transport for JSON-RPC; it may not run anything.
  assert.ok(!/child_process/.test(src), 'the bridge must not import child_process');
  assert.ok(
    !/eval\(|new Function\(/.test(src),
    'the bridge must not evaluate anything it receives',
  );
});
