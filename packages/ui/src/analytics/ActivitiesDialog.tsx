import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { SessionSummary } from '@ropeteam/contracts';
import { fmtTokens } from '@ropeteam/core';
import { fmtUsd } from './format.js';
import { IconX } from './icons.js';

/** MAX_SESSIONS_KEPT server-side — raised 20→50→75. */
export const SESSION_CAP = 75;

const GREEN = 'var(--success, #57a773)';

/**
 * The sessions feed as a popup — the same summaries the Sessions panel lists,
 * reachable from the header without scrolling the page. Portalled to body so a
 * backdrop-filtered ancestor can never pin it to a panel.
 */
export const ActivitiesDialog: React.FC<{
  name: string;
  windowLabel: string;
  sessions: SessionSummary[];
  /** Sessions with no start time — can't honestly be placed in a window. */
  undated: number;
  /** The snapshot's session buffer is full, so earlier activity is already gone. */
  truncated: boolean;
  showCost: boolean;
  onClose: () => void;
}> = ({ name, windowLabel, sessions, undated, truncated, showCost, onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="rt-ana-layer fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-2xl border border-white/10 bg-card-elevated shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`${name} activities`}
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] p-5">
          <div>
            {/* .eyebrow is line-height:1 with no margin, so anything directly
                under it collides with it — every eyebrow/title pair needs its
                own gap. */}
            <p className="eyebrow">Activities</p>
            <h2 className="mt-1.5 n-h4 text-text-primary">{name}</h2>
            <p className="n-label-regular mt-1 text-text-muted">
              {sessions.length} session{sessions.length === 1 ? '' : 's'} · {windowLabel} ·
              summaries only, never prompts or transcripts
              {undated > 0 && ` · ${undated} undated not shown`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-text-secondary transition-colors hover:text-text-primary"
          >
            <IconX size={15} />
          </button>
        </div>
        <div className="flex flex-col gap-2 overflow-y-auto p-5">
          {truncated && sessions.length > 0 && (
            <p className="n-label-regular text-text-muted">
              Retention-limited: only the last {SESSION_CAP} sessions are kept, so this range may
              be missing earlier activity.
            </p>
          )}
          {sessions.length === 0 ? (
            <p className="n-p3 text-text-muted">
              {truncated
                ? 'Nothing kept for this range — the snapshot only retains the most recent sessions, so older activity has already been dropped.'
                : 'No sessions in this window.'}
            </p>
          ) : (
            sessions.map((s) => (
              <div
                key={s.sessionId}
                className="flex flex-col gap-1.5 rounded-xl border border-white/[0.07] bg-white/[0.03] p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate n-p3-medium text-text-primary">
                      {s.private ? 'Private session' : (s.title ?? 'Untitled session')}
                    </span>
                    {s.project && (
                      <span
                        className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium leading-none"
                        style={{
                          background: 'var(--surface, rgba(255,255,255,0.04))',
                          color: 'var(--text-muted, #6b6b6b)',
                        }}
                      >
                        {s.project}
                      </span>
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-3 n-label-regular text-text-muted">
                    {s.tokens?.total ? <span>{fmtTokens(s.tokens.total)} tok</span> : null}
                    {showCost && (
                      <span className="n-label-medium" style={{ color: GREEN }}>
                        {fmtUsd(s.costUsd)}
                      </span>
                    )}
                  </span>
                </div>
                {s.description && <p className="n-p3 text-text-secondary">{s.description}</p>}
                {s.startedAt && (
                  <p className="n-label-regular text-text-dim">
                    {new Date(s.startedAt).toLocaleString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                    {s.subTasks?.length ? ` · ${s.subTasks.length} sub-tasks` : ''}
                  </p>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default ActivitiesDialog;
