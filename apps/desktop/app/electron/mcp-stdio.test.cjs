'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BRIDGE = path.join(__dirname, 'mcp-stdio.cjs');
const mcpContext = require('./mcp-context.cjs');

/**
 * The stdio bridge — Collab outside Workbench.
 *
 * The property that matters most here is PARITY: two transports now serve the
 * same tools, and the one that drifts is the one that quietly hands project
 * tools to an org that turned Collab off. So the tool list is asserted to come
 * from one shared spec rather than being rebuilt per transport.
 */

const withEnv = (vars, fn) => {
  const saved = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return fn();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
};

test('serverSpec is the single source of truth for both transports', () => {
  withEnv({ ROPETEAM_MCP: undefined }, () => {
    mcpContext.setSettingsProviderForTests(() => ({ sync: { collabMcp: false } }));
    const off = mcpContext.serverSpec();
    assert.equal(off.enabled, false);
    assert.deepEqual(
      off.tools.map((t) => t.name),
      ['ropeteam_status'],
      'Collab off must serve ONLY the status tool — never the project tools',
    );

    mcpContext.setSettingsProviderForTests(() => ({ sync: { collabMcp: true } }));
    const on = mcpContext.serverSpec();
    assert.equal(on.enabled, true);
    assert.deepEqual(on.tools.map((t) => t.name).sort(), [
      'project_changes',
      'project_context',
      'project_decisions',
      'project_list',
      'request_project_access',
      'who_knows_path',
      'work_attribution',
    ]);
    mcpContext.setSettingsProviderForTests(null);
  });
});

test('the in-process Workbench server still builds from that spec', () => {
  mcpContext.setSettingsProviderForTests(() => ({ sync: { collabMcp: true } }));
  const servers = mcpContext.contextServer();
  assert.ok(servers && servers.ropeteam, 'Workbench registration must keep working');
  mcpContext.setSettingsProviderForTests(null);
});

test('the shared error text does not name one tool for every failure', () => {
  const src = fs.readFileSync(path.join(__dirname, 'mcp-context.cjs'), 'utf8');
  const fallback = /default:\s*\n\s*\/\/[\s\S]*?return asText\(`([^`]*)`\)/.exec(src);
  assert.ok(fallback, 'errorText must keep a default branch');
  assert.ok(
    !/project decisions/i.test(fallback[1]),
    'a who_knows_path failure must not report "could not read project decisions"',
  );
});

test('the data directory is overridable and platform-correct', () => {
  const { defaultDataDir } = require('./mcp-stdio.cjs');
  withEnv({ ROPETEAM_DATA_DIR: '/tmp/explicit-dir' }, () => {
    assert.equal(defaultDataDir(), '/tmp/explicit-dir');
  });
  withEnv({ ROPETEAM_DATA_DIR: undefined }, () => {
    const d = defaultDataDir();
    assert.ok(d.includes('Ropeteam'), 'must resolve to the app userData directory');
    assert.ok(path.isAbsolute(d));
  });
});

test('--setup prints a runnable claude mcp add command', () => {
  const out = execFileSync('node', [BRIDGE, '--setup'], { encoding: 'utf8' });
  assert.match(out, /claude mcp add ropeteam -- node \//);
  assert.match(out, /mcp-stdio\.cjs/);
});

test('--check reports an unenrolled machine as unenrolled, and serves no project tools', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rope-stdio-'));
  try {
    const out = execFileSync('node', [BRIDGE, '--check'], {
      encoding: 'utf8',
      env: { ...process.env, ROPETEAM_DATA_DIR: dir, ROPETEAM_MCP: '' },
    });
    assert.match(out, /enrolled\s+NO/, 'an empty data dir is not enrolled');
    assert.match(out, /tools served\s+ropeteam_status/, 'and must advertise no project tools');
    assert.ok(!/project_context/.test(out));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the bridge never writes diagnostics to stdout — that channel is JSON-RPC', () => {
  const src = fs.readFileSync(BRIDGE, 'utf8');
  const body = src.slice(src.indexOf('main().catch'));
  assert.match(body, /process\.stderr\.write/, 'startup failures must go to stderr');
  assert.ok(
    !/console\.(log|error|warn)\(/.test(src),
    'console.* would corrupt the JSON-RPC stream on stdout',
  );
});

test('identity is never accepted from the caller', () => {
  const src = fs.readFileSync(BRIDGE, 'utf8');
  // The tool handlers receive validated args only; the request "extra" is
  // deliberately dropped. Nothing here may read a member/org/token from input.
  assert.ok(!/args\.(memberId|orgId|userId|token|actorId)/.test(src));
  assert.match(src, /t\.handler\(args, \{\}\)/, 'request extra must not reach the handler');
});
