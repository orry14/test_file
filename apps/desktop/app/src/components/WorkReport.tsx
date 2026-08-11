// WorkReport — one member's structured report for a window, as a manager reads
// it: the headline first, four judgement tiles, then the items grouped by
// project with their receipts and rubric.
//
// Read-only by design. This view never generates anything; it reads the cached
// report back over the device signature:
//
//   window.tokenAPI.workReport({ memberId, from, window })
//     -> report object (.headline, .items) or null
//
// `null` is the whole failure contract — the IPC layer swallows the reason, so
// an absent report is a neutral "nothing for this window yet", not an error. The
// error branch below only fires when the bridge itself is missing or the promise
// rejects.
//
//   <WorkReport memberId={dev.id} from={iso} windowLabel="this week" />
//   <WorkReport ... canAdjust onOpenSessions={(ids) => ...} />
import React, { useEffect, useMemo, useRef, useState } from 'react';

/**
 * A report the server is still generating reads as an empty one, so the panel
 * asks again a few times before believing it. Measured elsewhere in this
 * codebase: a real week takes ~100s to write, so these cover the common case
 * without pretending to cover the worst.
 */
// Backed off, not a flat interval: a report that is nearly ready should appear
// in a couple of seconds, and only a genuinely slow one should wait. Measured
// elsewhere in this codebase: a real week takes ~100s to write, so the tail is
// long enough to catch most of them without spinning for ever.
const REPORT_BACKOFF_MS = [2000, 3000, 5000, 8000, 12000, 15000, 20000, 25000];
import { AlertTriangle, CheckCircle2, CircleDashed } from 'lucide-react';
import { fmtInt, fmtTokens } from '../lib/aggregate';
import DaySpine from './DaySpine';
import ShotStrip from './ShotStrip';

const STATUS_META = {
  shipped: { label: 'shipped', cls: 'is-shipped', Icon: CheckCircle2 },
  in_progress: { label: 'in progress', cls: 'is-progress', Icon: CircleDashed },
  blocked: { label: 'blocked', cls: 'is-blocked', Icon: AlertTriangle },
};

function statusOf(item: any) {
  return STATUS_META[item && item.status] || STATUS_META.in_progress;
}

// Scores arrive from a server-side grader; clamp rather than trust, so a bad
// value paints a scale instead of an empty or overflowing one.
function score(n: unknown) {
  const v = Math.round(Number(n) || 0);
  return Math.max(0, Math.min(5, v));
}

// The viewer's own calendar date — what a click on "Today" is actually asking
// about. The server maps it to the member's matching day, so a manager whose
// clock still says Thursday reads the member's Thursday.
function localDate(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// One date back, in pure date arithmetic — no timezone may touch this.
function dayBefore(dateStr: string) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) - 86400000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
}

// "Thu 7 Aug" from a YYYY-MM-DD business date. Formatted as UTC on purpose:
// the string already IS the member's calendar date, and letting the viewer's
// zone reinterpret it would shift exactly the day this label exists to name.
function fmtBusinessDate(dateStr?: string | null) {
  const [y, m, d] = (dateStr || '').split('-').map(Number);
  if (!y || !m || !d) return '';
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

// Coarse age of a timestamp — hours for the first couple of days, then days.
// Precision beyond that is noise for a blocker a manager is about to unblock.
function fmtAge(iso?: string) {
  const t = Date.parse(iso || '');
  if (Number.isNaN(t)) return '';
  const hours = Math.max(0, Math.round((Date.now() - t) / 3600000));
  if (hours < 1) return 'just now';
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

// Five dots, filled to the score. Ordinal on purpose — a bar or a percentage
// would invite arithmetic on a judgement that isn't a measurement.
function DotScale({ value, tone }: { value?: number; tone?: string }) {
  const n = score(value);
  return (
    <span className={'wr-dots' + (tone ? ' ' + tone : '')} aria-label={`${n} of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={'wr-dot' + (i <= n ? ' on' : '')} />
      ))}
    </span>
  );
}

// The same scale, clickable. The grader is a decent first pass at "how much did
// this matter"; the manager is the authority. A correction persists and feeds
// later scoring, so the rubric learns this org's idea of important.
function ImpactDots({ value, onPick, busy }: { value?: number; onPick: (n: number) => void; busy?: boolean }) {
  const n = score(value);
  return (
    <span className="wr-dots wr-dots-set" role="group" aria-label="Set impact">
      {[1, 2, 3, 4, 5].map((i) => (
        <button
          key={i}
          type="button"
          className={'wr-dot wr-dot-btn' + (i <= n ? ' on' : '')}
          disabled={busy}
          onClick={() => onPick(i)}
          title={`Set impact to ${i}`}
          aria-label={`Set impact to ${i}`}
        />
      ))}
    </span>
  );
}

// One item: what was done and the receipts on the left, the rubric on the right.
// The rationale sits beside the scores deliberately — a bare "2/5" on someone's
// work is an accusation; the same number with its reasoning is coaching context.
function ItemRow({ item, memberId, windowFrom, canAdjust, onOpenSessions, shots }: { item: any; memberId?: string; windowFrom?: string; canAdjust?: boolean; onOpenSessions?: (ids: string[]) => void; shots?: Map<string, any> | null }) {
  const status = statusOf(item);
  const rubric = item.rubric || {};
  const evidence = item.evidence || {};
  const sessionIds = evidence.sessionIds || [];
  // Build screenshots captured during the sessions this item cites — the
  // visual next to the receipts. Joined at render, so the report artifact
  // stays text and retraction removes the image with its session.
  const itemShots = (shots
    ? sessionIds.map((id) => shots.get(id)).filter(Boolean)
    : []
  ).sort((a: any, b: any) => (b.ts || '').localeCompare(a.ts || '')).slice(0, 2);
  const bullets = item.bullets || [];
  const churning = score(rubric.execution) > 0 && score(rubric.execution) <= 2;

  const [impact, setImpact] = useState(score(rubric.impact));
  const [saveState, setSaveState] = useState(''); // '' | 'saving' | 'saved' | 'failed'

  // Keep in step when a new report arrives for the same item.
  useEffect(() => { setImpact(score(rubric.impact)); setSaveState(''); }, [rubric.impact]);

  const pickImpact = (next: number) => {
    if (!window.tokenAPI || !window.tokenAPI.adjustItem) { setSaveState('failed'); return; }
    const previous = impact;
    setImpact(next);
    setSaveState('saving');
    Promise.resolve(
      window.tokenAPI.adjustItem({
        memberId,
        itemTitle: item.title,
        windowFrom,
        impact: next,
      })
    )
      .then((res) => {
        // null means the write never landed — put the dots back rather than
        // leaving a score on screen that nothing recorded.
        if (!res || res.error) { setImpact(previous); setSaveState('failed'); return; }
        setSaveState('saved');
      })
      .catch(() => { setImpact(previous); setSaveState('failed'); });
  };

  return (
    <div className="wr-item">
      <div className="wr-item-main">
        <div className="wr-item-chips">
          <span className={'wr-status ' + status.cls}>
            <status.Icon size={11} />
            {status.label}
            {item.blocker && item.blocker.since ? ` · ${fmtAge(item.blocker.since)}` : ''}
          </span>
        </div>
        <div className="wr-item-title">{item.title}</div>

        {bullets.length > 0 && (
          <ul className="wr-bullets">
            {bullets.map((b, i) => <li key={i}>{b}</li>)}
          </ul>
        )}

        {item.blocker && item.blocker.text && (
          <p className="wr-blocker">
            <span className="wr-blocker-tag">Blocked</span>
            {item.blocker.text}
            {item.blocker.suggestedAction ? ` — ${item.blocker.suggestedAction}` : ''}
          </p>
        )}

        <ShotStrip shots={itemShots} />

        <p className="wr-receipts">
          {sessionIds.length > 0 && (
            <>{fmtInt(sessionIds.length)} session{sessionIds.length === 1 ? '' : 's'} · </>
          )}
          {evidence.files > 0 && <>{fmtInt(evidence.files)} files · </>}
          {evidence.commands > 0 && <>{fmtInt(evidence.commands)} commands · </>}
          {fmtTokens(evidence.tokens || 0)} tok
          {onOpenSessions && sessionIds.length > 0 && (
            <>
              {' · '}
              <button type="button" className="wr-link" onClick={() => onOpenSessions(sessionIds)}>
                view sessions →
              </button>
            </>
          )}
        </p>
      </div>

      <div className="wr-rubric">
        <div className="wr-rubric-row">
          <span>Complexity</span>
          <DotScale value={rubric.complexity} />
        </div>
        <div className="wr-rubric-row">
          <span>Impact</span>
          {canAdjust ? (
            <span className="wr-impact">
              <ImpactDots value={impact} onPick={pickImpact} busy={saveState === 'saving'} />
              {saveState === 'saved' && <span className="wr-saved">saved</span>}
              {saveState === 'failed' && <span className="wr-savefail">not saved</span>}
            </span>
          ) : (
            <DotScale value={impact} />
          )}
        </div>
        <div className="wr-rubric-row">
          <span>Execution</span>
          <DotScale value={rubric.execution} tone={churning ? 'warn' : ''} />
        </div>
        {rubric.executionLabel && (
          <p className={'wr-exec' + (churning ? ' warn' : '')}>{rubric.executionLabel}</p>
        )}
        {rubric.rationale && <p className="wr-rationale">{rubric.rationale}</p>}
      </div>
    </div>
  );
}

export default function WorkReport({
  memberId,
  from,
  windowLabel = 'this week',
  canAdjust = false,
  onOpenSessions,
  shots,
}: {
  memberId?: string;
  from?: string;
  windowLabel?: string;
  canAdjust?: boolean;
  onOpenSessions?: (ids: string[]) => void;
  shots?: Map<string, any> | null;
}) {
  const [status, setStatus] = useState('loading'); // loading | done | empty | error
  const [report, setReport] = useState<any>(null);
  const [nonce, setNonce] = useState(0);
  // Flipped back one day from whatever "Today" resolved to. Offered only on
  // the Today window — the other windows change too slowly to want it.
  const [shownDate, setShownDate] = useState<string | null>(null);
  // A late response from a superseded run (member or window changed mid-flight)
  // must not overwrite the current one.
  const runRef = useRef(0);

  useEffect(() => { setShownDate(null); }, [memberId, windowLabel]);

  useEffect(() => {
    if (!memberId) { setReport(null); setStatus('empty'); return undefined; }
    if (!window.tokenAPI || !window.tokenAPI.workReport) { setStatus('error'); return undefined; }
    const myRun = ++runRef.current;
    setReport(null);
    setStatus('loading');

    // What this run is asking about. For Today that is the VIEWER's calendar
    // date (the server maps it to the member's matching day); a flip asks for
    // an explicit earlier date instead.
    const isDay = windowLabel === 'Today';
    const askDate = shownDate || (isDay ? localDate() : undefined);

    // A miss is not necessarily "there is nothing" — the server kicks off a
    // generation on the way out and expects "the next poll" to collect it.
    // There was no next poll: the panel said "no report yet" and never asked
    // again, so switching member or window landed you on a bucket that WAS
    // being built and looked permanently empty until you navigated away and
    // back. Ask again a few times, then stop and mean it.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const attempt = (tries: number) => {
      Promise.resolve(window.tokenAPI.workReport({ memberId, from, window: windowLabel, date: askDate }))
        .then((res) => {
          if (runRef.current !== myRun) return; // superseded
          if (res && res.error) { setStatus('error'); return; }
          const items = (res && res.items) || [];
          if (!res || (!res.headline && items.length === 0)) {
            if (tries < REPORT_BACKOFF_MS.length) {
              // Say WHY it is still blank. "Reading the report" reads as
              // "there is nothing", and a manager concludes the member did no
              // work — the exact wrong conclusion while it is being written.
              setStatus('generating');
              timer = setTimeout(() => attempt(tries + 1), REPORT_BACKOFF_MS[tries]);
            } else {
              setStatus('empty');
            }
            return;
          }
          setReport(res);
          setStatus('done');
        })
        .catch(() => {
          if (runRef.current !== myRun) return;
          setStatus('error');
        });
    };
    attempt(0);

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [memberId, from, windowLabel, shownDate, nonce]);

  // Busiest project first — that is where the window actually went.
  const groups = useMemo(() => {
    const by = new Map<string, any[]>();
    for (const item of (report && report.items) || []) {
      const key = item.project || 'Unfiled';
      by.set(key, [...(by.get(key) || []), item]);
    }
    return [...by.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [report]);

  const tiles = useMemo(() => {
    const items = (report && report.items) || [];
    return {
      total: items.length,
      shipped: items.filter((i: any) => i.status === 'shipped').length,
      blocked: items.filter((i: any) => i.status === 'blocked').length,
      tokens: items.reduce((sum: number, i: any) => sum + ((i.evidence && i.evidence.tokens) || 0), 0),
      churn: items.filter((i: any) => {
        const e = score(i.rubric && i.rubric.execution);
        return e > 0 && e <= 2;
      }).length,
    };
  }, [report]);

  return (
    <section className="card work-report">
      <div className="wr-head">
        <div>
          <p className="panel-title">Work report</p>
          <p className="panel-sub wr-sub">Judged on what shipped, with the receipts attached</p>
        </div>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          {windowLabel === 'Today' && (
            <button
              type="button"
              className="wr-link"
              title="The day before"
              onClick={() => setShownDate(dayBefore(report?.windowDate || shownDate || localDate()))}
            >
              ‹ back
            </button>
          )}
          {/* The chip names the DAY, not just the word: "Today" in two cities
              is two different dates, and an unlabeled card reads as a bug.
              A flipped-back view is a specific date, never "Today" — and it
              says so from the click, not only once the report has loaded. */}
          <span className="wr-window">
            {(() => {
              const day = fmtBusinessDate(report?.windowDate || shownDate);
              if (report?.latest) return day ? `Latest · ${day}` : 'Latest';
              if (shownDate) return day || windowLabel;
              return day ? `${windowLabel} · ${day}` : windowLabel;
            })()}
          </span>
          {shownDate && (
            <button type="button" className="wr-link" onClick={() => setShownDate(null)}>
              today ›
            </button>
          )}
        </span>
      </div>

      {(status === 'loading' || status === 'generating') && (
        <p className="ps-status ps-loading" role="status">
          <span className="ps-shimmer">
            {status === 'generating' ? 'Writing this report — it takes a minute' : 'Reading the report'}
          </span>
          <span className="ps-dots" aria-hidden="true" />
        </p>
      )}

      {status === 'error' && (
        <p className="ps-status ps-error">
          Couldn’t load this report right now.{' '}
          <button type="button" className="wr-link" onClick={() => setNonce((n) => n + 1)}>
            Try again
          </button>
        </p>
      )}

      {status === 'empty' && (
        <p className="ps-status">
          No report for {shownDate ? fmtBusinessDate(shownDate) : windowLabel} yet — one appears
          once they’ve synced some work.
        </p>
      )}

      {status === 'done' && report && (
        <>
          {report.latest && (
            <p className="panel-sub wr-sub">
              Today’s report isn’t written yet — this is their most recent day.
            </p>
          )}
          {report.headline && <p className="wr-headline">{report.headline}</p>}

          <div className="wr-tiles">
            <div className="wr-tile">
              <p className="wr-tile-v">
                {fmtInt(tiles.shipped)}
                <span className="wr-tile-of"> / {fmtInt(tiles.total)} items</span>
              </p>
              <p className="wr-tile-k">shipped</p>
            </div>
            <div className="wr-tile">
              <p className={'wr-tile-v' + (tiles.blocked ? ' bad' : '')}>{fmtInt(tiles.blocked)}</p>
              <p className="wr-tile-k">{tiles.blocked ? 'needs you' : 'blockers'}</p>
            </div>
            <div className="wr-tile">
              {/* Abbreviated like the web tile and the day spine — a full
                  eleven-digit figure makes the reader count digits. */}
              <p className="wr-tile-v">{fmtTokens(tiles.tokens)}</p>
              <p className="wr-tile-k">tokens on this work</p>
            </div>
            <div className="wr-tile">
              <p className={'wr-tile-v' + (tiles.churn ? ' warn' : '')}>{fmtInt(tiles.churn)}</p>
              <p className="wr-tile-k">{tiles.churn ? 'worth a look' : 'churning'}</p>
            </div>
          </div>

          {/* The spine first — the report is read as a sequence. The grouped list
              stays below as the summary, and is all a report stored before the
              spine existed can render. */}
          {report.days && report.days.length > 0 && (
            <>
              <DaySpine days={report.days} />
              <div className="wr-spine-div">
                <h3>What it added up to</h3>
              </div>
            </>
          )}

          {groups.map(([project, items]) => (
            <div className="wr-group" key={project}>
              <div className="wr-group-head">
                <span className="chip">{project}</span>
                <span className="wr-group-meta">
                  {fmtInt(items.length)} item{items.length === 1 ? '' : 's'} ·{' '}
                  {fmtTokens(items.reduce((s, i) => s + ((i.evidence && i.evidence.tokens) || 0), 0))} tok
                </span>
              </div>
              {items.map((item: any, i: number) => (
                <ItemRow
                  key={item.id || project + i}
                  item={item}
                  memberId={memberId}
                  windowFrom={from}
                  canAdjust={canAdjust}
                  onOpenSessions={onOpenSessions}
                  shots={shots}
                />
              ))}
            </div>
          ))}

          <p className="wr-foot">
            {report.createdAt ? `As of ${fmtAge(report.createdAt)} ago · ` : ''}
            scores describe the work, never the person
          </p>
        </>
      )}
    </section>
  );
}
