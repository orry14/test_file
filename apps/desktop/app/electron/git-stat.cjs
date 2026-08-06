'use strict';

/**
 * Uncommitted work in one project, for the Workbench composer's chip.
 *
 * This is the ONLY place in the app that shells out to `git`, and the rule it
 * appears to break is worth restating precisely. `dataReader.cjs` may never
 * touch git because the scanner walks every project every 30s, and a call
 * blocking on an unmounted volume stalls the whole read — there is a test
 * asserting that file contains no `child_process`, and it still passes.
 *
 * This runs on demand, for ONE directory the member has open, with a hard
 * timeout, and every failure degrades to "no chip". No git on PATH, not a
 * repository, no commits yet, a wedged filesystem — all of them return
 * `{ ok: false }` rather than throwing, because a missing number must never
 * cost anyone their composer.
 *
 * `run` is injectable so the failure paths can be exercised rather than
 * asserted: a source grep proves the timeout is written down, not that it fires.
 */

const { execFile } = require('child_process');

const GIT_TIMEOUT_MS = 2500;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** Resolves the stdout string, or null for ANY failure. Never rejects. */
function runGit(args, cwd, timeoutMs = GIT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    try {
      execFile(
        'git',
        args,
        { cwd, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
        (err, stdout) => resolve(err ? null : String(stdout)),
      );
    } catch {
      // execFile can throw synchronously on a bad cwd rather than call back.
      resolve(null);
    }
  });
}

function parseNumstat(out) {
  let added = 0;
  let removed = 0;
  let files = 0;
  for (const line of String(out || '').split('\n')) {
    if (!line.trim()) continue;
    const [a, r] = line.split('\t');
    files += 1;
    // Binary files report '-' in both columns: they changed, but there is no
    // line count to add. Number('-') is NaN, which would poison the total.
    if (a !== '-') added += Number(a) || 0;
    if (r !== '-') removed += Number(r) || 0;
  }
  return { added, removed, files };
}

function countUntracked(out) {
  return String(out || '')
    .split('\n')
    .filter((l) => l.startsWith('??')).length;
}

/**
 * `{ ok: true, added, removed, files, untracked }`, or `{ ok: false }`.
 * The caller must have already established that `dir` is a known project.
 */
async function gitStat(dir, { run = runGit } = {}) {
  if (!dir) return { ok: false };

  // `HEAD` covers staged and unstaged together, which is what "uncommitted"
  // means to a reader. Before the first commit there is no HEAD, so fall back
  // to the index — otherwise a brand new project reports nothing forever.
  let out = await run(['diff', '--numstat', 'HEAD'], dir);
  if (out === null) out = await run(['diff', '--numstat'], dir);
  if (out === null) return { ok: false };

  const { added, removed, files } = parseNumstat(out);

  // Untracked files are invisible to `git diff`, so a session that only
  // CREATED files would otherwise report nothing changed at all.
  const status = await run(['status', '--porcelain', '--untracked-files=all'], dir);

  return { ok: true, added, removed, files, untracked: countUntracked(status) };
}

module.exports = { gitStat, runGit, parseNumstat, countUntracked, GIT_TIMEOUT_MS };
