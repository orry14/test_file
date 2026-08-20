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

/**
 * `--numstat` per file, rather than the aggregate `parseNumstat` returns.
 *
 * Same output, read a second way: the composer chip wants one total, the change
 * SHAPE wants "which file, how big". Binary files report `-` in both columns —
 * they changed, but there is no line count, so they are marked rather than
 * counted as zero.
 */
function parseNumstatFiles(out) {
  const rows = [];
  for (const line of String(out || '').split('\n')) {
    if (!line.trim()) continue;
    const [a, r, ...rest] = line.split('\t');
    const path = rest.join('\t').trim();
    if (!path) continue;
    const binary = a === '-' || r === '-';
    rows.push({
      path,
      added: binary ? 0 : Number(a) || 0,
      removed: binary ? 0 : Number(r) || 0,
      ...(binary ? { binary: true } : {}),
    });
  }
  return rows;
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

/**
 * Strip credentials from a remote URL.
 *
 * `https://user:token@github.com/org/repo.git` is a real shape in the wild, and
 * the token in it is a live credential. The host and path are what identify a
 * repo; the userinfo never is.
 */
function normalizeRemote(url) {
  const raw = String(url || '').trim();
  if (!raw) return undefined;
  // scheme://user:pass@host/path  →  scheme://host/path
  const stripped = raw.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1');
  return stripped.slice(0, 300);
}

/** A 40-char hex SHA and nothing else — never a ref, never a range. */
const SHA_RE = /^[0-9a-f]{40}$/;

/**
 * Commits landed in `dir` within a time window — METADATA ONLY.
 *
 * Read-only and after the fact: nothing hooks the developer's commit, nothing
 * changes their git workflow, and a failure at any step yields an empty list.
 * The format string asks for exactly two fields, so no message or diff can be
 * carried out of here even by accident.
 *
 * Bounded by --max-count as well as by the window: a session that ran for days
 * beside a rebase must not produce a hundred rows.
 */
async function gitCommits(dir, { sinceIso, untilIso, max = 10, run = runGit } = {}) {
  if (!dir || !sinceIso) return [];
  const args = [
    'log',
    `--max-count=${Math.max(1, Math.min(50, Number(max) || 10))}`,
    `--since=${sinceIso}`,
    // %H = full sha, %cI = committer date ISO. Deliberately NOT %s (subject).
    '--pretty=format:%H %cI',
  ];
  if (untilIso) args.push(`--until=${untilIso}`);
  const out = await run(args, dir);
  if (out === null) return [];

  const [branch, remote] = await Promise.all([
    run(['rev-parse', '--abbrev-ref', 'HEAD'], dir),
    run(['config', '--get', 'remote.origin.url'], dir),
  ]);
  const branchName = (branch || '').trim().slice(0, 200) || undefined;
  const remoteUrl = normalizeRemote(remote);

  const commits = [];
  for (const line of String(out).split('\n')) {
    const [sha, at] = line.trim().split(/\s+/);
    if (!sha || !SHA_RE.test(sha) || !at) continue;
    commits.push({
      sha,
      at,
      ...(branchName ? { branch: branchName } : {}),
      ...(remoteUrl ? { remote: remoteUrl } : {}),
    });
  }
  return commits;
}

/**
 * `git show` for ONE sha, in the reader's OWN clone.
 *
 * This is the half that never touches Ropeteam: a collaborator inspects a
 * commit locally, so the diff is read from their disk and no source code is
 * uploaded, proxied or stored. Every failure is a typed reason rather than a
 * throw, because "you don't have that commit yet" is the common case and needs
 * to read as guidance, not as an error.
 */
async function gitShow(dir, sha, { run = runGit, maxChars = 60000 } = {}) {
  if (!dir) return { ok: false, reason: 'no-repo' };
  if (!SHA_RE.test(String(sha || ''))) return { ok: false, reason: 'bad-sha' };

  // "There is no repository here" and "this repository has not got that commit"
  // need different words: one says fix your setup, the other says pull. Without
  // this check both surfaced as unknown-sha and the UI told a member to pull
  // from a directory that was never a clone.
  const isRepo = await run(['rev-parse', '--git-dir'], dir);
  if (isRepo === null) return { ok: false, reason: 'no-repo' };

  // Does this clone even know the object? `cat-file -e` answers without
  // printing it, so a missing commit costs nothing.
  const known = await run(['cat-file', '-e', `${sha}^{commit}`], dir);
  if (known === null) return { ok: false, reason: 'unknown-sha' };

  const out = await run(['show', '--stat', '--patch', '--no-color', sha], dir, 8000);
  if (out === null) return { ok: false, reason: 'show-failed' };
  const text = String(out);
  return {
    ok: true,
    text: text.slice(0, maxChars),
    truncated: text.length > maxChars,
  };
}

/**
 * Who this checkout is, locally — for deciding whether Ropeteam's recorded
 * commits describe THIS repository at all.
 *
 * Returns the normalized origin (credentials stripped) and the current HEAD.
 * Reads nothing but git metadata: no file contents, no diff, and nothing here
 * ever leaves the machine — the caller compares locally against metadata
 * Ropeteam already holds.
 */
async function localRepoIdentity(dir, { run = runGit } = {}) {
  if (!dir) return { ok: false, reason: 'no-repo' };
  const isRepo = await run(['rev-parse', '--git-dir'], dir);
  if (isRepo === null) return { ok: false, reason: 'no-repo' };
  const [remote, head, branch] = await Promise.all([
    run(['config', '--get', 'remote.origin.url'], dir),
    run(['rev-parse', 'HEAD'], dir),
    run(['rev-parse', '--abbrev-ref', 'HEAD'], dir),
  ]);
  return {
    ok: true,
    remote: normalizeRemote(remote),
    head: (head || '').trim() || undefined,
    branch: (branch || '').trim().slice(0, 200) || undefined,
  };
}

/**
 * Is this working tree at or after that commit?
 *
 * ── WHY ANCESTRY AND NOT MERE PRESENCE ─────────────────────────────────────
 * "Do I have the object?" is the wrong question, and answering it produced a
 * confidently wrong verdict in testing: a full clone holds every commit in the
 * repository, so an object check reports "up to date" for a working tree that
 * is checked out five commits back — and the same is true after a `fetch` with
 * no merge, which is the ordinary state of a developer who has not pulled.
 *
 * `merge-base --is-ancestor` asks what actually matters: is the recorded commit
 * already part of my history? A missing object is answered first and means NO
 * outright — you cannot be at or after a commit you do not have.
 *
 * `true` / `false` are verdicts; `null` means the question could not be
 * answered (not a repository, or git unavailable) and the caller must report
 * UNKNOWN rather than guess.
 */
async function containsCommit(dir, sha, { run = runGit } = {}) {
  if (!dir || !SHA_RE.test(String(sha || ''))) return null;
  const isRepo = await run(['rev-parse', '--git-dir'], dir);
  if (isRepo === null) return null;
  // Absent object → definitively behind, and asking about ancestry would error.
  if ((await run(['cat-file', '-e', `${sha}^{commit}`], dir)) === null) return false;
  // Exit 0 = ancestor of HEAD. Exit 1 = not. runGit maps any non-zero to null,
  // so a null here is "not an ancestor" — the object is known to exist.
  return (await run(['merge-base', '--is-ancestor', sha, 'HEAD'], dir)) !== null;
}

/**
 * A ref the user typed or a branch name we read back — never trusted verbatim.
 *
 * `runGit` uses execFile, so there is no shell and no shell injection. The live
 * risk is ARGUMENT injection: git happily reads `--upload-pack=…`, `--output=…`
 * and friends out of a positional slot, so a "branch name" beginning with a
 * dash is a flag, not a ref.
 *
 * Rather than blacklist, this resolves every ref through `rev-parse` ONCE and
 * everything downstream operates on the 40-hex sha that comes back. A ref never
 * reaches `git diff` at all, so the whole class is closed rather than filtered.
 */
// `~` and `^` are ordinary navigation (`HEAD~1`, `main^`) and must be allowed
// or the most common refs a person types are rejected. Braces are NOT allowed,
// so `^{tree}`-style peeling cannot be smuggled past the `^{commit}` this code
// appends itself. A leading character that is not alphanumeric is refused, which
// is what keeps a flag out of a positional slot.
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._\/@+~^-]{0,199}$/;

async function resolveRef(dir, ref, { run = runGit } = {}) {
  const r = String(ref == null ? '' : ref).trim();
  // A leading dash is a flag; `..`/`^{` are range and peel syntax we resolve
  // ourselves rather than let a caller smuggle in.
  if (!REF_RE.test(r) || r.includes('..')) return null;
  const out = await run(['rev-parse', '--verify', '--quiet', `${r}^{commit}`], dir);
  const sha = String(out || '').trim();
  return SHA_RE.test(sha) ? sha : null;
}

/**
 * Diff two refs that already exist in the reader's OWN clone.
 *
 * Local only, by construction: git reads objects from this working copy and the
 * text never leaves the machine. Ropeteam is not involved and is not consulted —
 * the same property the committed-changes viewer already has.
 *
 * `mergeBase` (default) compares like a pull request does: what `head` adds
 * since the two diverged, so changes that landed on `base` afterwards are not
 * reported as if the reader had removed them. Pass `false` for the literal
 * tree-to-tree difference.
 *
 * Every failure is a typed reason. "That branch does not exist here" and "these
 * histories are unrelated" are ordinary answers on a shared project, not errors.
 */
async function gitCompare(dir, baseRef, headRef, { run = runGit, maxChars = 60000, mergeBase = true } = {}) {
  if (!dir) return { ok: false, reason: 'no-repo' };
  if (await run(['rev-parse', '--git-dir'], dir) === null) return { ok: false, reason: 'no-repo' };

  const base = await resolveRef(dir, baseRef, { run });
  const head = await resolveRef(dir, headRef, { run });
  if (!base || !head) {
    // Malformed input and a ref this clone simply has not fetched are different
    // problems: one is a mistake, the other is "pull first".
    const malformed = !REF_RE.test(String(baseRef || '')) || !REF_RE.test(String(headRef || ''));
    return { ok: false, reason: malformed ? 'bad-ref' : 'unknown-ref' };
  }

  let from = base;
  if (mergeBase) {
    const mb = String((await run(['merge-base', base, head], dir)) || '').trim();
    // No common ancestor — two histories grafted into one clone, or an unrelated
    // repository. Saying so beats rendering a diff of everything.
    if (!SHA_RE.test(mb)) return { ok: false, reason: 'unrelated', baseSha: base, headSha: head };
    from = mb;
    // `head` is already contained in `base`: with merge-base semantics the
    // answer is legitimately "nothing added", but an empty diff alone reads as
    // "no changes" and hides WHY. Say it instead.
    if (from === head) {
      return { ok: true, text: '', truncated: false, baseSha: base, headSha: head,
        mergeBaseSha: from, headIsAncestor: true };
    }
  }

  const out = await run(['diff', '--stat', '--patch', '--no-color', from, head, '--'], dir, 8000);
  if (out === null) return { ok: false, reason: 'diff-failed', baseSha: base, headSha: head };
  const text = String(out);
  return {
    ok: true,
    text: text.slice(0, maxChars),
    truncated: text.length > maxChars,
    baseSha: base,
    headSha: head,
    ...(mergeBase && from !== base ? { mergeBaseSha: from } : {}),
  };
}

/** Shape only, and small: a working tree with hundreds of dirty files is noise. */
const MAX_SHAPE_FILES = 25;

/**
 * Generated and vendored paths, which are never interesting as "work".
 *
 * Deliberately mirrors the API's `work-overlap.ts` stoplist rather than importing
 * it — the desktop does not depend on the API's source, and this list exists for
 * a local reason: a regenerated lockfile is thousands of lines and would sit at
 * the top of every "biggest change" list, burying the file someone actually
 * touched. Kept in step by intent, not by build.
 */
const SHAPE_STOP_FILES = new Set([
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'cargo.lock',
  'composer.lock', 'gemfile.lock', 'go.sum', 'poetry.lock', 'bun.lockb',
]);
const SHAPE_STOP_DIR_RE =
  /(^|\/)(node_modules|dist|build|out|vendor|coverage|__snapshots__|\.next|\.turbo)(\/|$)/;
const SHAPE_STOP_FILE_RE = /\.(min\.(js|css)|map|snap)$/i;

// ── historical contributors, from the reader's OWN clone ─────────────────────

/** How far back a contributor scan looks. A file's owners, not its full saga. */
const CONTRIB_MAX_COMMITS = 400;
/** People named per path. Beyond a handful, "ask someone" stops being useful. */
const CONTRIB_MAX_PEOPLE = 5;
/** git log over a whole repo can be slow; this scan is best-effort, never blocking. */
const CONTRIB_TIMEOUT_MS = 5000;

/**
 * Who has historically committed to one path, read from the LOCAL repository.
 *
 * ── WHY THIS RUNS HERE AND UPLOADS NOTHING ─────────────────────────────────
 * `who_knows_path` could only ever answer from Ropeteam-synced sessions, so it
 * said "no recorded edits" for the most heavily worked files in the repo — the
 * acceptance audit watched it answer "who should I ask about the device
 * authentication code?" with, in effect, "nobody", while 713 commits of real
 * history sat on the same disk.
 *
 * The fix deliberately does NOT send git history to the server. The person
 * asking the question already has the whole history in their own clone and can
 * run `git log` against it themselves; reading it locally discloses nothing
 * that was not already theirs. Uploading it would mean putting author names and
 * email addresses into Ropeteam — PII the product does not currently hold — and
 * would strain the promise, repeated in every context reply, that Ropeteam
 * stores commit metadata only.
 *
 * So: the server answers "who is active in this file in Ropeteam sessions", the
 * local clone answers "who has historically owned it", and the two are rendered
 * as separate lists because they are different claims from different sources.
 *
 * Names, never addresses: `%an` is what a reader needs to know who to ask.
 * Emails are not collected even locally, so they cannot leak by a later change.
 * No subject lines (`%s` is free text that can carry incident detail), no patch
 * text, no file contents.
 */
async function gitPathContributors(dir, { path: filePath, run = runGit, maxCommits = CONTRIB_MAX_COMMITS } = {}) {
  if (!dir || typeof filePath !== 'string' || !filePath) return null;
  // An absolute path or an escape is never a real question about this repo.
  if (filePath.startsWith('/') || filePath.includes('..')) return null;
  if (shapeStoplisted(filePath)) return null;

  const isRepo = await run(['rev-parse', '--git-dir'], dir);
  if (isRepo === null) return null;

  // --follow tracks the file across renames, which is exactly the history a
  // reader wants; `--` guards a path that looks like a ref.
  const out = await run(
    [
      'log',
      `--max-count=${Math.max(1, Math.min(2000, maxCommits))}`,
      '--no-merges',
      '--follow',
      '--pretty=format:%an%x00%cI',
      '--',
      filePath,
    ],
    dir,
    CONTRIB_TIMEOUT_MS,
  );
  if (out === null) return null;

  const byName = new Map();
  let total = 0;
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [name, at] = line.split('\u0000');
    const who = String(name || '').trim().slice(0, 80);
    if (!who) continue;
    total += 1;
    const cur = byName.get(who) || { name: who, commits: 0, lastAt: '' };
    cur.commits += 1;
    if (at && at > cur.lastAt) cur.lastAt = at;
    byName.set(who, cur);
  }
  if (!total) return { path: filePath, contributors: [], totalCommits: 0, more: 0 };

  const ranked = [...byName.values()].sort(
    (a, b) => b.commits - a.commits || b.lastAt.localeCompare(a.lastAt),
  );
  return {
    path: filePath,
    contributors: ranked.slice(0, CONTRIB_MAX_PEOPLE),
    totalCommits: total,
    // Named honestly rather than silently truncated.
    more: Math.max(0, ranked.length - CONTRIB_MAX_PEOPLE),
  };
}


/**
 * Per-file counts for one commit, from the LOCAL clone.
 *
 * `--format=` suppresses the header so the output is pure numstat. Used by the
 * MCP change reader to summarise a diff before quoting it — same trust model
 * as gitShow: the reader's own git, about a commit they already possess.
 */
async function gitShowNumstat(dir, sha, { run = runGit } = {}) {
  if (!SHA_RE.test(String(sha || ''))) return null;
  const isRepo = await run(['rev-parse', '--git-dir'], dir);
  if (isRepo === null) return null;
  const out = await run(['show', '--numstat', '--format=', sha], dir, 8000);
  if (out === null) return null;
  return parseNumstatFiles(out);
}


function shapeStoplisted(p) {
  const lower = String(p || '').toLowerCase();
  if (SHAPE_STOP_FILES.has(lower.split('/').pop() || '')) return true;
  if (SHAPE_STOP_DIR_RE.test(lower)) return true;
  return SHAPE_STOP_FILE_RE.test(lower);
}

/**
 * The SHAPE of uncommitted work in one repository — counts, never content.
 *
 * This is the deliberate alternative to session patches. It answers the question
 * a collaborator actually faces when live overlap fires — "is this a typo fix or
 * a rewrite?" — using numbers, so no line of source has to leave the machine.
 *
 * What it produces per file: repo-relative path, lines added, lines removed, and
 * whether it is binary. What it CANNOT produce, by construction: any content.
 * `--numstat` prints counts and paths and nothing else, so there is no diff text
 * in this code path to leak even by mistake.
 *
 * Untracked files are counted, never named: that is where `.env`, `*.pem` and
 * scratch dumps live, and a filename alone can disclose plenty.
 *
 * `paths` narrows the result to files the caller already has a reason to know
 * about — the session's own edited set — so an unrelated dirty file elsewhere in
 * the tree is not described at all.
 */
async function gitUncommittedShape(dir, { paths = null, run = runGit, max = MAX_SHAPE_FILES } = {}) {
  if (!dir) return null;
  if ((await run(['rev-parse', '--git-dir'], dir)) === null) return null;

  // HEAD covers staged and unstaged together, which is what "uncommitted" means
  // to a reader; before the first commit there is no HEAD, so fall back.
  let out = await run(['diff', '--numstat', 'HEAD'], dir);
  if (out === null) out = await run(['diff', '--numstat'], dir);
  if (out === null) return null;

  let rows = parseNumstatFiles(out).filter((r) => !shapeStoplisted(r.path));
  if (paths) {
    const want = new Set([...paths].map((p) => String(p).replace(/\\+/g, '/')));
    rows = rows.filter((r) => want.has(r.path));
  }
  rows.sort((a, b) => b.added + b.removed - (a.added + a.removed));
  const clipped = rows.length > max;
  rows = rows.slice(0, max);

  const status = await run(['status', '--porcelain', '--untracked-files=all'], dir);
  return {
    files: rows,
    added: rows.reduce((n, r) => n + r.added, 0),
    removed: rows.reduce((n, r) => n + r.removed, 0),
    // Counted, never named.
    untracked: countUntracked(status),
    ...(clipped ? { moreFiles: true } : {}),
  };
}


module.exports = {
  gitStat, runGit, parseNumstat, countUntracked, GIT_TIMEOUT_MS,
  gitCommits, gitShow, normalizeRemote, SHA_RE,
  localRepoIdentity, containsCommit,
  resolveRef, gitCompare, REF_RE,
  gitUncommittedShape, parseNumstatFiles, shapeStoplisted, MAX_SHAPE_FILES,
  gitPathContributors, CONTRIB_MAX_PEOPLE, gitShowNumstat,
};
