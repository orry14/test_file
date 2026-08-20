#!/usr/bin/env node
'use strict';

/**
 * Ropeteam Collab over stdio — the same tools, outside Workbench.
 *
 * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
 * The Workbench registers the Collab tools with `createSdkMcpServer`, which is
 * an IN-PROCESS server: it lives inside the Electron process that created it
 * and exposes no transport, so a separate Claude Code — the one a developer
 * actually works in — has nothing to connect to. The plan asked for both:
 * "Workbench registers it automatically; members can add it to their terminal
 * Claude config, so the value works outside Workbench too." This is that half.
 *
 * ── WHAT IS NEW HERE, AND WHAT IS NOT ──────────────────────────────────────
 * New: one transport. `tools()` is imported verbatim from mcp-context.cjs, so
 * the tool set, their schemas, the untrusted-data framing and every refusal
 * string are the same objects the Workbench serves. Nothing about
 * authorization is re-implemented, re-decided, or widened here.
 *
 * ── WHY STDIO AND NOT A LOCAL HTTP PORT ────────────────────────────────────
 * A port would be a second attack surface on the developer's machine: anything
 * that can reach loopback could read their project context, so it would need
 * its own authentication — a second credential to mint, store and revoke, for
 * no gain. stdio has no listener. The process is spawned by the developer's own
 * Claude Code, runs as them, and dies with it.
 *
 * ── THE SECURITY MODEL, WHICH IS THE EXISTING ONE ──────────────────────────
 * · Identity is not a parameter. It is read from this machine's own enrolled
 *   device (`sync-identity.json` + keypair) in the member's own userData
 *   directory. The model cannot name a member, an org or a device; it can only
 *   ask about a project, and the server decides what that means for whoever
 *   this device belongs to.
 * · Every call leaves as an Ed25519-signed envelope through sync.cjs and lands
 *   on DeviceSignatureGuard → assertReadable → the project grant. Authorization
 *   is evaluated SERVER-side, per request, exactly as for the Workbench.
 * · The private key never enters the model's context; only signatures leave.
 * · Read-only. There is no exec path in this process, so it cannot run anything
 *   on this machine or anyone else's.
 * · Scope is unchanged: `docs`. No transcripts, no chat, no session patches, no
 *   new permission scope.
 * · Commit METADATA only. A diff is read from the developer's own clone by
 *   their own git; source code never transits Ropeteam.
 *
 * ── SETUP ──────────────────────────────────────────────────────────────────
 *   node mcp-stdio.cjs --setup     prints the exact `claude mcp add` command
 *   node mcp-stdio.cjs --check     reports enrollment, org flag and tool list
 */

const os = require('os');
const path = require('path');

/**
 * The member's Electron userData directory — the one the desktop app enrolled
 * into. Same identity, same keypair, same settings; this process only reads it.
 * `ROPETEAM_DATA_DIR` overrides for self-hosted or test installs.
 */
function defaultDataDir() {
  // `ROPETEAM_ENDPOINT` is the sibling override, applied in refreshOrgFlag():
  // both exist for self-hosted and development installs. Neither is a
  // credential — the device key in the data directory is what authorizes, and
  // pointing at a different API cannot make an unenrolled machine authorized.
  if (process.env.ROPETEAM_DATA_DIR) return process.env.ROPETEAM_DATA_DIR;
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Ropeteam');
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Ropeteam');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Ropeteam');
}

const DATA_DIR = defaultDataDir();

const sync = require('./sync.cjs');
const store = require('./store.cjs');
sync.init(DATA_DIR);
store.init(DATA_DIR);

const mcpContext = require('./mcp-context.cjs');

/**
 * Refresh the org's Collab flag before advertising anything.
 *
 * Best-effort and non-fatal: the persisted value from the desktop app's last
 * run is the fallback. Worth doing because this process may start on a machine
 * whose Workbench has not run for days, and an org that has since turned Collab
 * OFF should stop advertising the tools here too.
 *
 * A stale flag can only ever affect which tools are LISTED. It cannot serve
 * data: every call is authorized server-side at request time, so a member whose
 * grant was revoked is refused whatever this file believes.
 */
async function refreshOrgFlag() {
  try {
    const endpoint = store.getSettings().sync.endpoint;
    if (!endpoint || !sync.getIdentity()) return;
    const cfg = await sync.fetchCompanionConfig({ endpoint });
    if (!cfg || typeof cfg !== 'object') return;
    // setRemoteConfig REPLACES the stored config (same as the desktop app's own
    // refresh), so an endpoint this install was pointed at explicitly has to be
    // reapplied or the next call silently goes to the bundled default.
    const override = process.env.ROPETEAM_ENDPOINT;
    store.setRemoteConfig(
      override
        ? { ...cfg, sync: { ...(cfg.sync || {}), environment: '', endpoint: override } }
        : cfg,
    );
  } catch {
    /* offline, or the API is down — keep the last known value */
  }
}

function status() {
  const identity = sync.getIdentity();
  const settings = store.getSettings();
  return {
    dataDir: DATA_DIR,
    enrolled: !!identity,
    memberId: identity ? identity.memberId : null,
    orgId: identity ? identity.orgId : null,
    endpoint: settings.sync.endpoint || null,
    collabMcp: settings.sync.collabMcp === true,
    enabled: mcpContext.ENABLED(),
  };
}

async function main() {
  const arg = process.argv[2];

  if (arg === '--setup') {
    const here = path.join(__dirname, 'mcp-stdio.cjs');
    process.stdout.write(
      '\nRegister Ropeteam Collab with Claude Code:\n\n' +
        `  claude mcp add ropeteam -- node ${here}\n\n` +
        'Then, in any project:\n\n' +
        '  claude\n' +
        '  > /mcp            # ropeteam should be listed\n\n' +
        'Requirements: this machine must already be enrolled in Ropeteam (sign in\n' +
        'through the desktop app once), and your organization must have Collab\n' +
        'enabled. Check both with:\n\n' +
        `  node ${here} --check\n\n`,
    );
    return;
  }

  if (arg === '--check') {
    await refreshOrgFlag();
    const s = status();
    const out = [];
    out.push('');
    out.push(`  data directory   ${s.dataDir}`);
    out.push(`  enrolled         ${s.enrolled ? `yes (org ${s.orgId})` : 'NO — sign in through the Ropeteam desktop app first'}`);
    out.push(`  API endpoint     ${s.endpoint || '(none)'}`);
    out.push(`  Collab enabled   ${s.collabMcp ? 'yes' : 'NO — an org admin must turn Collab on'}`);
    // What would ACTUALLY be served, not the full catalogue: with Collab off
    // this is the single self-describing status tool, and saying otherwise
    // would promise context that no call can return.
    out.push(`  tools served     ${mcpContext.serverSpec().tools.map((t) => t.name).join(', ')}`);
    out.push('');
    process.stdout.write(out.join('\n'));
    return;
  }

  // ── the server ───────────────────────────────────────────────────────────
  // Required lazily so --setup and --check work even if the MCP SDK is missing.
  const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
  const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');

  await refreshOrgFlag();

  // ONE source of truth with the Workbench: same instructions, same tool list,
  // same disabled behaviour. mcp-context decides; this file only carries.
  const spec = mcpContext.serverSpec();
  const server = new McpServer(
    { name: 'ropeteam', version: '0.1.0' },
    { instructions: spec.instructions },
  );

  // The SAME tool objects the Workbench serves — name, description, zod schema
  // and handler, unmodified.
  for (const t of spec.tools) {
    server.registerTool(
      t.name,
      {
        description: t.description,
        ...(t.inputSchema ? { inputSchema: t.inputSchema } : {}),
        ...(t.annotations ? { annotations: t.annotations } : {}),
        ...(t._meta ? { _meta: t._meta } : {}),
      },
      // The handler is invoked with the validated args; the second argument is
      // the SDK's request extra, which these tools deliberately ignore — there
      // is nothing in a request that may influence identity.
      async (args) => t.handler(args, {}),
    );
  }

  await server.connect(new StdioServerTransport());
}

// Only when RUN, never when required. Importing this module to read
// `defaultDataDir` or `status` must not open a server on stdio and hang the
// importer — which is exactly what a test discovered.
if (require.main === module) {
  main().catch((e) => {
    // stdout is the JSON-RPC channel — diagnostics must never land there.
    process.stderr.write(`ropeteam mcp: ${(e && e.message) || e}\n`);
    process.exit(1);
  });
}

module.exports = { defaultDataDir, status, refreshOrgFlag };
