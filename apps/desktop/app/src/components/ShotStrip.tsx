import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

// Build screenshots as a row of thumbnails, each opening a lightbox. Fed from
// the synced per-session `shot` — the report and the story both join through
// this, so the two surfaces show screenshots the same way.
export default function ShotStrip({ shots }: { shots?: any[] }) {
  const [open, setOpen] = useState<any>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  // R2-backed deploys send a presigned `url`; an unconfigured one still sends
  // inline bytes. Either renders, and a shot with neither is skipped.
  const src = (sh: any) => sh.url || sh.dataUrl || '';
  const usable = (shots || []).filter((sh) => src(sh));
  if (!usable.length) return null;

  const when = (iso?: string) =>
    iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

  return (
    <>
      <div className="shot-strip">
        {usable.map((sh, i) => (
          <button
            key={(sh.sessionId || '') + (sh.ts || i)}
            type="button"
            className="shot-thumb"
            onClick={() => setOpen(sh)}
            title={sh.caption || 'Build screenshot'}
          >
            <img src={src(sh)} alt={sh.caption || 'Build screenshot'} loading="lazy" />
          </button>
        ))}
      </div>

      {/* Portalled to body: cards use backdrop-filter, which turns them into
          the containing block for fixed children — rendered in place, the
          lightbox pins to the card instead of the screen. */}
      {open && createPortal(
        <div className="ma-modal" onClick={() => setOpen(null)} role="presentation">
          <div
            className="glass-overlay shot-light"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Build screenshot"
          >
            <img src={src(open)} alt={open.caption || 'Build screenshot'} />
            <p className="shot-light-cap">
              {open.caption || 'Build screenshot'}
              {open.ts ? <span> · {when(open.ts)}</span> : null}
            </p>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
