import type { DiffDocument, DiffFile, DiffHunk, DiffLine, DiffSource } from './types.js';

/**
 * Parse unified diff text into a DiffDocument.
 *
 * Written against real `git show --stat --patch` output, which means the input
 * is NOT a bare patch: it opens with the commit header, the message, and a
 * diffstat block. Everything before the first `diff --git` is preamble and is
 * skipped rather than guessed at.
 *
 * ── LENIENCY IS A REQUIREMENT, NOT A KINDNESS ──────────────────────────────
 * The text arrives capped (`gitShow` slices at maxChars), so the final hunk is
 * routinely cut mid-line — sometimes mid-escape. A parser that throws, or that
 * discards a file because its last hunk is ragged, turns "large commit" into
 * "no diff". So this never throws: anything it cannot place is collected in
 * `unparsed` and the rest is returned.
 */

const HUNK_RE = /^@@+ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const emptyFile = (path: string): DiffFile => ({
  path,
  status: 'modified',
  added: 0,
  removed: 0,
  hunks: [],
});

/**
 * `diff --git a/x b/y` — the paths are quoted when they contain spaces or
 * unicode, so prefer the explicit `---`/`+++` lines when they arrive and fall
 * back to this only for the header.
 */
function pathsFromGitHeader(line: string): { a?: string; b?: string } {
  const rest = line.slice('diff --git '.length);
  // Unquoted, common case: "a/path b/path". Split on " b/" which cannot appear
  // inside a path prefix produced by git.
  const m = /^a\/(.*) b\/(.*)$/.exec(rest);
  if (m) return { a: m[1], b: m[2] };
  const q = /^"a\/(.*)" "b\/(.*)"$/.exec(rest);
  if (q) return { a: unquote(q[1]), b: unquote(q[2]) };
  return {};
}

const unquote = (s: string): string => s.replace(/\\(.)/g, '$1');

const stripPrefix = (p: string): string =>
  p === '/dev/null' ? p : p.replace(/^[ab]\//, '').replace(/^"|"$/g, '');

export function parseUnifiedDiff(
  text: string,
  opts: { source?: DiffSource; truncated?: boolean } = {},
): DiffDocument {
  const doc: DiffDocument = {
    source: opts.source ?? 'local-commit',
    files: [],
    truncated: opts.truncated === true,
  };
  const unparsed: string[] = [];
  if (typeof text !== 'string' || text === '') {
    if (unparsed.length) doc.unparsed = unparsed;
    return doc;
  }

  const lines = text.split('\n');
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  let seenFirstFile = false;
  // Subject: the first non-empty indented line of a `git show` message block.
  let subject: string | undefined;
  let isMerge = false;

  const closeFile = (): void => {
    if (file) doc.files.push(file);
    file = null;
    hunk = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith('diff --git ')) {
      closeFile();
      seenFirstFile = true;
      const { a, b } = pathsFromGitHeader(line);
      file = emptyFile(b || a || '(unknown)');
      if (a && b && a !== b) file.previousPath = a;
      continue;
    }

    // Preamble of `git show`: commit line, Author/Date, message, diffstat.
    if (!seenFirstFile) {
      // `Merge: <sha> <sha>` — git will emit a stat but no patch below.
      if (line.startsWith('Merge: ')) isMerge = true;
      if (!subject && /^ {4}\S/.test(line)) subject = line.trim();
      continue;
    }
    if (!file) {
      unparsed.push(line);
      continue;
    }

    if (line.startsWith('new file mode')) {
      file.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      file.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from ')) {
      file.status = 'renamed';
      file.previousPath = stripPrefix(line.slice('rename from '.length));
      continue;
    }
    if (line.startsWith('rename to ')) {
      file.status = 'renamed';
      file.path = stripPrefix(line.slice('rename to '.length));
      continue;
    }
    // Both spellings git uses. A binary file has no readable hunks, and saying
    // "no changes" for one would be a lie.
    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      file.status = 'binary';
      hunk = null;
      continue;
    }
    if (line.startsWith('--- ')) {
      const p = stripPrefix(line.slice(4));
      if (p === '/dev/null') file.status = 'added';
      else if (file.status === 'modified' && !file.previousPath) file.previousPath = undefined;
      continue;
    }
    if (line.startsWith('+++ ')) {
      const p = stripPrefix(line.slice(4));
      if (p === '/dev/null') file.status = 'deleted';
      else if (p && file.status !== 'renamed') file.path = p;
      continue;
    }
    // Metadata git emits that carries no content.
    if (
      line.startsWith('index ') ||
      line.startsWith('old mode ') ||
      line.startsWith('new mode ') ||
      line.startsWith('similarity index ') ||
      line.startsWith('dissimilarity index ') ||
      line.startsWith('copy from ') ||
      line.startsWith('copy to ')
    ) {
      continue;
    }

    const hm = HUNK_RE.exec(line);
    if (hm) {
      oldNo = Number(hm[1]);
      newNo = Number(hm[3]);
      hunk = { header: line, oldStart: oldNo, newStart: newNo, lines: [] };
      file.hunks.push(hunk);
      continue;
    }

    if (!hunk) {
      // Content outside any hunk. Blank tail lines are ordinary; anything else
      // is worth surfacing rather than dropping.
      if (line !== '') unparsed.push(line);
      continue;
    }

    if (line.startsWith('\\')) {
      hunk.lines.push({ kind: '\\', text: line.slice(1).trim() });
      continue;
    }

    const kind = line[0];
    const body = line.slice(1);
    if (kind === '+') {
      const dl: DiffLine = { kind: '+', text: body, newNumber: newNo++ };
      hunk.lines.push(dl);
      file.added += 1;
    } else if (kind === '-') {
      const dl: DiffLine = { kind: '-', text: body, oldNumber: oldNo++ };
      hunk.lines.push(dl);
      file.removed += 1;
    } else if (kind === ' ' || line === '') {
      // A truly empty line inside a hunk is context whose single leading space
      // was trimmed somewhere upstream — treat it as context, not as a break.
      hunk.lines.push({ kind: ' ', text: body, oldNumber: oldNo++, newNumber: newNo++ });
    } else {
      // Cut mid-line by the size cap, or genuinely malformed. Either way it is
      // the tail: record it and stop trusting this hunk.
      unparsed.push(line);
      file.truncated = true;
      doc.truncated = true;
      hunk = null;
    }
  }

  closeFile();
  if (subject) doc.subject = subject;
  if (isMerge && doc.files.length === 0) doc.isMerge = true;
  if (unparsed.length) doc.unparsed = unparsed;
  return doc;
}

/** Totals for a whole document — the header line of any viewer. */
export function diffTotals(doc: DiffDocument): { files: number; added: number; removed: number } {
  return doc.files.reduce(
    (acc, f) => ({ files: acc.files + 1, added: acc.added + f.added, removed: acc.removed + f.removed }),
    { files: 0, added: 0, removed: 0 },
  );
}

/**
 * Pair each hunk's lines into side-by-side rows.
 *
 * Removals and additions that sit together in one run are the same edit seen
 * from two sides, so they pair up; a run of one kind pads the other column with
 * `null` rather than inventing a line.
 */
export function sideBySideRows(hunk: DiffHunk): { left: DiffLine | null; right: DiffLine | null }[] {
  const rows: { left: DiffLine | null; right: DiffLine | null }[] = [];
  let i = 0;
  while (i < hunk.lines.length) {
    const line = hunk.lines[i];
    if (line.kind === ' ' || line.kind === '\\') {
      rows.push({ left: line, right: line });
      i += 1;
      continue;
    }
    const removals: DiffLine[] = [];
    const additions: DiffLine[] = [];
    while (i < hunk.lines.length && hunk.lines[i].kind === '-') removals.push(hunk.lines[i++]);
    while (i < hunk.lines.length && hunk.lines[i].kind === '+') additions.push(hunk.lines[i++]);
    const n = Math.max(removals.length, additions.length);
    for (let k = 0; k < n; k++) {
      rows.push({ left: removals[k] ?? null, right: additions[k] ?? null });
    }
  }
  return rows;
}
