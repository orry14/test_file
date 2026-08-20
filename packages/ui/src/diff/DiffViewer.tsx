import React, { useMemo, useState } from 'react';
import type { DiffDocument, DiffFile, DiffFreshness, DiffHunk, DiffLine } from './types.js';
import { diffTotals, sideBySideRows } from './parse.js';

/**
 * The one diff renderer.
 *
 * Presentational and source-agnostic: it takes a DiffDocument and knows nothing
 * about git, Ropeteam or where the text came from. That is deliberate — a
 * session patch and a pull-request diff are meant to arrive here unchanged.
 *
 * Two things it does that a generic viewer does not:
 *   · `overlapsMine` marks files the reader themselves has been editing, which
 *     is the whole reason a collaborator opens someone else's diff;
 *   · truncation is stated, never implied. A patch that stops early without
 *     saying so reads as a smaller change than it is, which is the one failure
 *     mode that quietly misleads.
 */

const cls = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(' ');

const STATUS_LABEL: Record<DiffFile['status'], string> = {
  added: 'added',
  modified: 'modified',
  deleted: 'deleted',
  renamed: 'renamed',
  binary: 'binary',
};

function Counts({ added, removed }: { added: number; removed: number }): React.ReactElement {
  return (
    <span className="shrink-0 tabular-nums text-[11px]">
      {added > 0 ? <span className="text-emerald-400">+{added}</span> : null}
      {added > 0 && removed > 0 ? ' ' : null}
      {removed > 0 ? <span className="text-rose-400">−{removed}</span> : null}
      {added === 0 && removed === 0 ? <span className="opacity-45">no line changes</span> : null}
    </span>
  );
}

function Gutter({ n }: { n?: number }): React.ReactElement {
  return (
    <span className="w-10 shrink-0 select-none pr-2 text-right text-[10.5px] tabular-nums opacity-35">
      {n ?? ''}
    </span>
  );
}

function lineTone(kind: DiffLine['kind']): string {
  if (kind === '+') return 'bg-emerald-500/10 text-emerald-200';
  if (kind === '-') return 'bg-rose-500/10 text-rose-200';
  if (kind === '\\') return 'opacity-45 italic';
  return '';
}

function UnifiedHunk({ hunk }: { hunk: DiffHunk }): React.ReactElement {
  return (
    <div>
      <div className="bg-white/[0.04] px-2 py-0.5 text-[10.5px] opacity-50">{hunk.header}</div>
      {hunk.lines.map((l, i) => (
        <div key={i} className={cls('flex items-start whitespace-pre-wrap px-1', lineTone(l.kind))}>
          <Gutter n={l.oldNumber} />
          <Gutter n={l.newNumber} />
          <span className="w-3 shrink-0 select-none opacity-50">{l.kind === '\\' ? '' : l.kind}</span>
          <span className="min-w-0 flex-1 break-all">{l.kind === '\\' ? `(${l.text})` : l.text}</span>
        </div>
      ))}
    </div>
  );
}

function SideBySideHunk({ hunk }: { hunk: DiffHunk }): React.ReactElement {
  const rows = useMemo(() => sideBySideRows(hunk), [hunk]);
  return (
    <div>
      <div className="bg-white/[0.04] px-2 py-0.5 text-[10.5px] opacity-50">{hunk.header}</div>
      {rows.map((r, i) => (
        <div key={i} className="flex items-stretch">
          <div
            className={cls(
              'flex min-w-0 flex-1 items-start whitespace-pre-wrap px-1',
              r.left ? lineTone(r.left.kind) : 'bg-white/[0.02]',
            )}>
            <Gutter n={r.left?.oldNumber} />
            <span className="min-w-0 flex-1 break-all">{r.left ? r.left.text : ''}</span>
          </div>
          <div className="w-px shrink-0 bg-white/10" />
          <div
            className={cls(
              'flex min-w-0 flex-1 items-start whitespace-pre-wrap px-1',
              r.right ? lineTone(r.right.kind) : 'bg-white/[0.02]',
            )}>
            <Gutter n={r.right?.newNumber} />
            <span className="min-w-0 flex-1 break-all">{r.right ? r.right.text : ''}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * The three freshness states, each said plainly.
 *
 * `unknown` is rendered rather than hidden. It is a real answer — the checkout
 * could not be identified as this repository — and silence would be read as
 * "fine", which is the one thing it does not mean. Keeping it visible is what
 * preserves the conservative behaviour the assessment already has.
 */
function Freshness({ f }: { f: DiffFreshness }): React.ReactElement {
  const tone =
    f.state === 'behind'
      ? 'bg-amber-400/10 text-amber-200/90'
      : f.state === 'current'
        ? 'bg-emerald-500/10 text-emerald-200/80'
        : 'bg-white/[0.05] opacity-60';
  const fallback =
    f.state === 'behind'
      ? 'Your checkout is behind this change — pull before relying on the surrounding code.'
      : f.state === 'current'
        ? 'Your checkout contains this change.'
        : 'Freshness against your checkout is unknown.';
  return (
    <div
      data-freshness={f.state}
      className={cls('rounded px-2 py-1 text-[10.5px]', tone)}>
      {f.detail || fallback}
    </div>
  );
}

function FileBlock({
  file,
  mode,
  defaultOpen,
}: {
  file: DiffFile;
  mode: 'unified' | 'split';
  defaultOpen: boolean;
}): React.ReactElement {
  const [open, setOpen] = useState(defaultOpen);
  const Hunk = mode === 'split' ? SideBySideHunk : UnifiedHunk;
  return (
    <div className="rounded border border-white/10">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-baseline gap-2 rounded px-2 py-1 text-left hover:bg-white/[0.05]">
        <span className="w-3 shrink-0 select-none opacity-45">{open ? '▾' : '▸'}</span>
        <span className="min-w-0 flex-1 truncate text-[11.5px]">
          {file.status === 'renamed' && file.previousPath ? (
            <>
              <span className="opacity-55">{file.previousPath}</span>
              <span className="opacity-40"> → </span>
              {file.path}
            </>
          ) : (
            file.path
          )}
        </span>
        {file.overlapsMine ? (
          <span
            title="You have been editing this file too"
            className="shrink-0 rounded bg-amber-400/15 px-1 text-[10px] text-amber-300">
            you too
          </span>
        ) : null}
        <span className="shrink-0 text-[10px] opacity-45">{STATUS_LABEL[file.status]}</span>
        <Counts added={file.added} removed={file.removed} />
      </button>

      {open ? (
        <div className="overflow-x-auto border-t border-white/10 text-[11px] leading-snug">
          {file.status === 'binary' ? (
            <div className="px-2 py-1.5 text-[11px] opacity-55">
              Binary file — no text diff to show.
            </div>
          ) : file.hunks.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px] opacity-55">
              {file.status === 'renamed'
                ? 'Renamed with no content change.'
                : 'No textual changes recorded for this file.'}
            </div>
          ) : (
            file.hunks.map((h, i) => <Hunk key={i} hunk={h} />)
          )}
          {file.truncated ? (
            <div className="px-2 py-1 text-[10.5px] text-amber-300/80">
              This file's diff was cut short — open it in your own clone for the rest.
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface DiffViewerProps {
  doc: DiffDocument;
  /** Start with every file expanded. Off by default: a large diff should open as a list. */
  expandAll?: boolean;
  /** Initial layout; the reader can switch. */
  mode?: 'unified' | 'split';
  className?: string;
}

export function DiffViewer({
  doc,
  expandAll = false,
  mode: initialMode = 'unified',
  className,
}: DiffViewerProps): React.ReactElement {
  const [mode, setMode] = useState<'unified' | 'split'>(initialMode);
  const totals = useMemo(() => diffTotals(doc), [doc]);
  // A short diff is meant to be read immediately; a long one is meant to be scanned.
  const openByDefault = expandAll || doc.files.length <= 3;

  if (!doc.files.length) {
    return (
      <div className={cls('text-[11px] opacity-55', className)}>
        {doc.note
          ? doc.note
          : doc.isMerge
          ? 'Merge commit — git does not produce a combined patch for merges, so there is ' +
            'nothing to render here. Inspect its parents in your own clone.'
          : doc.truncated
            ? 'The diff was cut short before any file could be read — open it in your own clone.'
            : 'No file changes to show.'}
      </div>
    );
  }

  return (
    <div className={cls('flex flex-col gap-1.5', className)}>
      <div className="flex items-baseline gap-2 text-[11px]">
        <span className="opacity-60">
          {totals.files} file{totals.files === 1 ? '' : 's'}
        </span>
        <Counts added={totals.added} removed={totals.removed} />
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => setMode((m) => (m === 'unified' ? 'split' : 'unified'))}
          className="rounded px-1 text-[10.5px] opacity-60 hover:bg-white/[0.06] hover:opacity-90">
          {mode === 'unified' ? 'side by side' : 'unified'}
        </button>
      </div>

      {doc.freshness ? <Freshness f={doc.freshness} /> : null}

      {doc.files.map((f, i) => (
        <FileBlock key={`${f.path}:${i}`} file={f} mode={mode} defaultOpen={openByDefault} />
      ))}

      {doc.truncated ? (
        <div className="rounded bg-amber-400/10 px-2 py-1 text-[10.5px] text-amber-200/90">
          This diff was truncated — some changes are not shown. Ropeteam caps what it renders;
          your own clone has the whole change.
        </div>
      ) : null}
    </div>
  );
}
