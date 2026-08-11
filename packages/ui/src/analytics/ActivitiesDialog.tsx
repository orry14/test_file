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
    <div className="rt-ana-layer" onClick={onClose} role="presentation">
      <div
        className="rt-ana-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`${name} activities`}
      >
        <div className="rt-ana-modal-head">
          <div>
            <p className="rt-ana-eyebrow">Activities</p>
            <h2 className="rt-ana-modal-name rt-ana-h4 rt-ana-tp">{name}</h2>
            <p className="rt-ana-modal-sub rt-ana-lab-rg rt-ana-tm">
              {sessions.length} session{sessions.length === 1 ? '' : 's'} · {windowLabel} ·
              summaries only, never prompts or transcripts
              {undated > 0 && ` · ${undated} undated not shown`}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rt-ana-iconbtn">
            <IconX size={15} />
          </button>
        </div>
        <div className="rt-ana-modal-body">
          {truncated && sessions.length > 0 && (
            <p className="rt-ana-lab-rg rt-ana-tm">
              Retention-limited: only the last {SESSION_CAP} sessions are kept, so this range may
              be missing earlier activity.
            </p>
          )}
          {sessions.length === 0 ? (
            <p className="rt-ana-p3 rt-ana-tm">
              {truncated
                ? 'Nothing kept for this range — the snapshot only retains the most recent sessions, so older activity has already been dropped.'
                : 'No sessions in this window.'}
            </p>
          ) : (
            sessions.map((s) => (
              <div key={s.sessionId} className="rt-ana-session">
                <div className="rt-ana-session-top">
                  <span className="rt-ana-session-name">
                    <span className="rt-ana-trunc rt-ana-p3m rt-ana-tp">
                      {s.private ? 'Private session' : (s.title ?? 'Untitled session')}
                    </span>
                    {s.project && <span className="rt-ana-projchip">{s.project}</span>}
                  </span>
                  <span className="rt-ana-session-nums rt-ana-lab-rg rt-ana-tm">
                    {s.tokens?.total ? <span>{fmtTokens(s.tokens.total)} tok</span> : null}
                    {showCost && (
                      <span className="rt-ana-lab-md" style={{ color: GREEN }}>
                        {fmtUsd(s.costUsd)}
                      </span>
                    )}
                  </span>
                </div>
                {s.description && <p className="rt-ana-p3 rt-ana-ts">{s.description}</p>}
                {s.startedAt && (
                  <p className="rt-ana-lab-rg rt-ana-td">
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
