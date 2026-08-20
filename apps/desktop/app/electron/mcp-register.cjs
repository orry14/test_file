'use strict';

/**
 * Registering Ropeteam's MCP bridge with the member's own Claude Code.
 *
 * ── THE PROBLEM ────────────────────────────────────────────────────────────
 * Everything about Collab worked except getting it turned on. `--setup` printed
 * a command and the member had to find the app's bundled script path, open a
 * terminal, and run `claude mcp add` themselves. A new joiner should not have to
 * know what MCP is; the intended experience is install → sign in → open Claude
 * Code → the context is there.
 *
 * ── WHAT THIS DOES, AND WHAT IT REFUSES TO DO ──────────────────────────────
 * It shells out to the member's OWN `claude` binary — the supported, documented
 * way to register a server — with `--scope user`, so the bridge is available in
 * every directory they later open rather than only the one they happened to be
 * in. That is the whole reason for user scope: a per-project registration would
 * reproduce the original problem the first time they cloned something else.
 *
 * It does NOT write Claude's config file directly. Editing another tool's
 * on-disk state behind its back is how you corrupt it on the next format change,
 * and the CLI is the contract. If the CLI is missing, this reports that and the
 * printed instructions remain the fallback — an honest failure, not a guess.
 *
 * It never reads, writes, or passes a Claude or Anthropic credential. The
 * command it runs contains a file path and nothing else.
 *
 * Idempotent: a member who already registered manually is left alone.
 */

const { execFile } = require('child_process');
const path = require('path');
const claudeCli = require('./claude-cli.cjs');

/** The server name under which the bridge is registered. */
const SERVER_NAME = 'ropeteam';

/** Registration is a one-off local command, not a long job. */
const TIMEOUT_MS = 15000;

/** The bridge script this app ships. Absolute, because Claude resolves it later. */
function bridgePath() {
  return path.join(__dirname, 'mcp-stdio.cjs');
}

function run(bin, args) {
  return new Promise((resolve) => {
    try {
      execFile(
        bin,
        args,
        { timeout: TIMEOUT_MS, windowsHide: true, env: claudeCli.childEnv() },
        (err, stdout, stderr) =>
          resolve({
            ok: !err,
            out: String(stdout || ''),
            err: String((err && err.message) || stderr || ''),
          }),
      );
    } catch (e) {
      resolve({ ok: false, out: '', err: String((e && e.message) || e) });
    }
  });
}

/**
 * Is the bridge already registered with this machine's Claude Code?
 *
 * `null` means the question could not be asked — no binary, or the CLI failed —
 * which is deliberately distinct from `false` ("asked, and it is not there").
 * Registering on a `null` would mean acting on an unknown state.
 */
async function isRegistered() {
  const bin = claudeCli.locateBinary();
  if (!bin) return null;
  const res = await run(bin, ['mcp', 'list']);
  if (!res.ok) return null;
  return new RegExp(`(^|\\s)${SERVER_NAME}\\b`, 'm').test(res.out);
}

/**
 * Register the bridge, unless it is already there.
 *
 * Always resolves — a failure here must never block sign-in. The member is
 * enrolled either way; the worst case is that they fall back to the printed
 * command, exactly as before.
 *
 * Returns one of:
 *   { status: 'registered' }   — newly added
 *   { status: 'already' }      — nothing to do
 *   { status: 'no-cli' }       — Claude Code is not installed or not findable
 *   { status: 'failed', error }— the CLI refused; `error` is its own message
 */
async function ensureRegistered() {
  const bin = claudeCli.locateBinary();
  if (!bin) return { status: 'no-cli' };

  const already = await isRegistered();
  if (already === true) return { status: 'already' };

  const res = await run(bin, [
    'mcp',
    'add',
    SERVER_NAME,
    // Every directory, not just this one. A per-project scope would leave the
    // member re-running this for each repository they clone, which is the
    // manual step this exists to remove.
    '--scope',
    'user',
    '--',
    // `node`, deliberately, not `process.execPath`. Inside Electron execPath is
    // the Electron binary, which only behaves as Node when ELECTRON_RUN_AS_NODE
    // is set in the environment Claude spawns it in — an env var we would be
    // relying on a third party to preserve. `node` is what the printed
    // instructions have always used and what has been verified end to end.
    'node',
    bridgePath(),
  ]);
  if (!res.ok) return { status: 'failed', error: res.err.slice(0, 300) };
  return { status: 'registered' };
}

/**
 * Remove the registration. The member is entitled to undo anything the app did
 * to their own tooling, and an app that can only add is one people stop
 * trusting with their config.
 */
async function unregister() {
  const bin = claudeCli.locateBinary();
  if (!bin) return { status: 'no-cli' };
  const res = await run(bin, ['mcp', 'remove', SERVER_NAME, '--scope', 'user']);
  return res.ok ? { status: 'removed' } : { status: 'failed', error: res.err.slice(0, 300) };
}

/** The command a member would run by hand — the fallback we print on failure. */
function manualCommand() {
  return `claude mcp add ${SERVER_NAME} --scope user -- node ${bridgePath()}`;
}

module.exports = {
  SERVER_NAME,
  bridgePath,
  isRegistered,
  ensureRegistered,
  unregister,
  manualCommand,
};
