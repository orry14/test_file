/**
 * A project room's Docs tab — the living PRD and decision log the members'
 * own machines maintain. Read-mostly by design: the one write here is the
 * reviewed toggle, and Refresh only ASKS for a regeneration (the member's
 * device or the server fallback does the writing).
 */

import React, { useEffect, useRef, useState } from 'react';
import type { ProjectDoc, ProjectDocKind } from '@ropeteam/contracts';
import { renderInline } from './richtext.js';
import type { ChatDataSource } from './types.js';

type Docs = { prd: ProjectDoc | null; decisions: ProjectDoc | null };

function ago(iso?: string): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** Plain text with "- " bullets — the only structure a doc body carries. */
function DocBody({ text }: { text: string }): React.ReactElement {
  const lines = text.split('\n');
  const out: React.ReactNode[] = [];
  let bullets: string[] = [];
  const flush = (key: string) => {
    if (!bullets.length) return;
    out.push(
      <ul key={key} className="mb-2 list-disc space-y-1 pl-5">
        {bullets.map((b, i) => (
          <li key={i} className="text-[13px] leading-relaxed text-text-primary">
            {renderInline(b, `${key}:${i}`)}
          </li>
        ))}
      </ul>,
    );
    bullets = [];
  };
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('- ')) {
      bullets.push(trimmed.slice(2));
      return;
    }
    flush(`ul:${i}`);
    if (trimmed) {
      out.push(
        <p key={`p:${i}`} className="mb-2 text-[13px] leading-relaxed text-text-primary">
          {renderInline(trimmed, `p:${i}`)}
        </p>,
      );
    }
  });
  flush('ul:end');
  return <>{out}</>;
}

export function DocsPanel({
  projectKey,
  ds,
}: {
  projectKey: string;
  ds: ChatDataSource;
}): React.ReactElement {
  const [docs, setDocs] = useState<Docs | null>(null);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState<ProjectDocKind>('prd');
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const deadRef = useRef(false);

  const load = () => {
    if (!ds.getProjectDocs) return;
    ds.getProjectDocs(projectKey)
      .then((d) => {
        if (!deadRef.current) {
          setDocs(d);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!deadRef.current) setLoading(false);
      });
  };

  useEffect(() => {
    deadRef.current = false;
    setDocs(null);
    setLoading(true);
    setNotice(null);
    load();
    return () => {
      deadRef.current = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectKey]);

  const doc = kind === 'prd' ? docs?.prd : docs?.decisions;

  const refresh = () => {
    if (!ds.refreshProjectDoc || refreshing) return;
    setRefreshing(true);
    setNotice(null);
    ds.refreshProjectDoc(projectKey, kind)
      .then((r) => {
        if (deadRef.current) return;
        if (r && r.kicked === false) {
          setNotice('It will update from a project member’s own machine next time one is running.');
        } else {
          // Device path resolves after the run; server path needs a moment.
          setNotice('Updating…');
          setTimeout(() => {
            if (!deadRef.current) {
              load();
              setNotice(null);
            }
          }, 4_000);
        }
      })
      .catch(() => {
        if (!deadRef.current) setNotice('Could not refresh right now.');
      })
      .finally(() => {
        if (!deadRef.current) setRefreshing(false);
        load();
      });
  };

  const toggleReviewed = () => {
    if (!ds.setDocReviewed || !doc) return;
    ds.setDocReviewed(projectKey, kind, doc.status !== 'reviewed')
      .then((updated) => {
        if (deadRef.current || !updated) return;
        setDocs((prev) =>
          prev ? { ...prev, [kind === 'prd' ? 'prd' : 'decisions']: updated } : prev,
        );
      })
      .catch(() => {});
  };

  const chip = (active: boolean) =>
    `rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
      active ? 'bg-white/10 text-text-primary' : 'text-text-secondary hover:text-text-primary'
    }`;

  return (
    <div className="py-2">
      <div className="mb-3 flex items-center gap-1">
        <button type="button" onClick={() => setKind('prd')} className={chip(kind === 'prd')}>
          PRD
        </button>
        <button
          type="button"
          onClick={() => setKind('decisions')}
          className={chip(kind === 'decisions')}
        >
          Decision log
        </button>
        {ds.refreshProjectDoc ? (
          <button
            type="button"
            onClick={refresh}
            disabled={refreshing}
            className="ml-auto rounded-full border border-white/10 px-2.5 py-0.5 text-[11px] font-semibold text-text-secondary hover:text-text-primary disabled:opacity-50"
          >
            {refreshing ? 'Writing…' : 'Refresh'}
          </button>
        ) : null}
      </div>
      {notice ? <p className="mb-3 text-[12px] text-text-secondary">{notice}</p> : null}

      {loading ? (
        <p className="n-p2 text-text-secondary">Loading…</p>
      ) : !doc ? (
        <p className="max-w-[52ch] text-[13px] text-text-secondary">
          {kind === 'prd'
            ? 'No PRD yet. It writes itself from the team’s work on this project — a first draft appears once a project member’s app has produced one.'
            : 'No decisions recorded yet. Entries appear as the work shows real decisions — an approach adopted, an alternative rejected, a scope call.'}
        </p>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                doc.status === 'reviewed'
                  ? 'bg-emerald-500/15 text-emerald-400'
                  : 'bg-white/10 text-text-secondary'
              }`}
            >
              {doc.status === 'reviewed' ? 'Reviewed' : 'AI draft'}
            </span>
            {doc.stale ? (
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-400">
                Awaiting rewrite
              </span>
            ) : null}
            <span className="text-[11px] text-text-secondary">
              rev {doc.rev} · updated {ago(doc.updatedAt)} · {doc.model}
            </span>
            {ds.setDocReviewed ? (
              <button
                type="button"
                onClick={toggleReviewed}
                className="text-[11px] font-semibold text-primary hover:opacity-80"
              >
                {doc.status === 'reviewed' ? 'Mark draft' : 'Mark reviewed'}
              </button>
            ) : null}
          </div>

          {kind === 'prd'
            ? (doc.sections ?? [])
                .filter((s) => s.body.trim())
                .map((s) => (
                  <section key={s.key} className="mb-4">
                    <h4 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-text-secondary">
                      {s.title}
                    </h4>
                    <DocBody text={s.body} />
                  </section>
                ))
            : [...(doc.entries ?? [])].reverse().map((e, i) => (
                <section key={`${e.date}:${e.title}:${i}`} className="mb-4">
                  <span className="flex items-baseline gap-2">
                    <span className="text-[13px] font-semibold text-text-primary">
                      {renderInline(e.title, `t:${i}`)}
                    </span>
                    <span className="text-[11px] text-text-secondary">{e.date}</span>
                  </span>
                  <p className="mt-1 text-[13px] leading-relaxed text-text-primary opacity-90">
                    {renderInline(e.detail, `d:${i}`)}
                  </p>
                </section>
              ))}

          {doc.changeNotes.length ? (
            <details className="mt-5">
              <summary className="cursor-pointer text-[11px] font-semibold text-text-secondary">
                Revision history
              </summary>
              <ul className="mt-2 space-y-1 pl-1">
                {[...doc.changeNotes].reverse().map((note, i) => (
                  <li key={i} className="text-[12px] text-text-secondary">
                    rev {doc.rev - i}: {note}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
    </div>
  );
}
