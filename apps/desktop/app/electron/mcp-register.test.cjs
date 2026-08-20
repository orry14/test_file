'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const reg = require('./mcp-register.cjs');

/**
 * AUTOMATIC MCP REGISTRATION.
 *
 * The employee should never have to know what MCP is. Before this, the app
 * printed `claude mcp add …` and left them to find the bundled script path and
 * run it in a terminal — which meant Collab was, in practice, off for anyone
 * who did not already understand the plumbing.
 *
 * These pin the parts that must not drift: what gets registered, that it is
 * user-scoped, that it is idempotent, that it never carries a credential, and
 * that a missing Claude Code degrades to instructions rather than an error.
 */

const SRC = fs.readFileSync(path.join(__dirname, 'mcp-register.cjs'), 'utf8');

/**
 * Source with comments stripped — the same trick context-client.test.cjs uses.
 * These assertions are about what the CODE does, and this module documents at
 * length what it deliberately does NOT do, so matching on prose would fail on
 * the file's own explanation of itself.
 */
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => l.replace(/(^|[^:])\/\/.*$/, '$1'))
  .join('\n');

test('the registered command points at the bundled bridge, absolutely', () => {
  const p = reg.bridgePath();
  assert.ok(path.isAbsolute(p), 'Claude resolves this later, from another cwd');
  assert.ok(p.endsWith('mcp-stdio.cjs'));
  assert.ok(fs.existsSync(p), 'the bridge this registers must actually exist');
});

test('registration is USER-scoped, so it works in every repo they open next', () => {
  // A project-scoped registration would reproduce the original problem the
  // first time the member cloned a second repository.
  assert.match(reg.manualCommand(), /--scope user/);
  assert.match(CODE, /'--scope',\s*\n?\s*'user',/);
});

test('it runs `node`, never the Electron binary', () => {
  // process.execPath inside Electron is the Electron binary, which only acts
  // as Node when ELECTRON_RUN_AS_NODE is set in the environment that spawns
  // it — an env var a third-party tool has no reason to preserve.
  assert.match(reg.manualCommand(), /-- node \//);
  assert.ok(!/process\.execPath/.test(CODE), 'execPath must not be used as the interpreter');
});

test('no credential of any kind is passed to the CLI', () => {
  const FORBIDDEN = /ANTHROPIC_API_KEY|anthropicKey|CLAUDE_CODE_OAUTH_TOKEN|--token|--api-key|Bearer/;
  assert.ok(!FORBIDDEN.test(CODE), 'registration is a file path and nothing else');
  assert.ok(!FORBIDDEN.test(reg.manualCommand()));
});

test("it never writes Claude's config file directly", () => {
  // Editing another tool's on-disk state behind its back breaks on its next
  // format change. The CLI is the contract.
  assert.ok(!/\.claude\.json|writeFileSync|mcpServers/.test(CODE));
});

test('a missing Claude Code is reported, never treated as "not registered"', async () => {
  // `null` from isRegistered means "could not ask", which must not be confused
  // with "asked, and it is absent" — registering on an unknown state is how you
  // end up with duplicates.
  assert.match(CODE, /if \(!bin\) return null;/);
  assert.match(CODE, /status: 'no-cli'/);
});

test('a member can undo it — the app does not get to be one-way', async () => {
  assert.strictEqual(typeof reg.unregister, 'function');
  assert.match(CODE, /'mcp',\s*\n?\s*'remove'/);
});

test('the fallback instructions still exist and are runnable as printed', () => {
  const cmd = reg.manualCommand();
  assert.match(cmd, /^claude mcp add ropeteam --scope user -- node \//);
  assert.ok(fs.existsSync(cmd.split(' ').at(-1)), 'the printed path must exist');
});
