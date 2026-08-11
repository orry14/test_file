import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SessionShot } from '@ropeteam/contracts';

export interface StripShot extends SessionShot {
  sessionId?: string;
}

/**
 * Build screenshots as a row of thumbnails, each opening a lightbox. Fed from
 * the synced per-session `shot` — the work report and the progress story both
 * join through this, so screenshots look the same everywhere they appear.
 */
export const ShotStrip: React.FC<{ shots: StripShot[] }> = ({ shots }) => {
  const [open, setOpen] = useState<StripShot | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  // R2-backed deploys send a presigned `url`; an unconfigured one still sends
  // inline bytes. Either renders, and a shot with neither is skipped.
  const src = (sh: StripShot): string => sh.url || sh.dataUrl || '';
  const usable = shots.filter((sh) => src(sh));
  if (!usable.length) return null;

  const when = (iso?: string): string =>
    iso
      ? new Date(iso).toLocaleString([], {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';

  return (
    <>
      <div className="rt-ana-shots">
        {usable.map((sh, i) => (
          <button
            key={(sh.sessionId ?? '') + sh.ts + i}
            type="button"
            onClick={() => setOpen(sh)}
            title={sh.caption || 'Build screenshot'}
            className="rt-ana-shot"
          >
            <img src={src(sh)} alt={sh.caption || 'Build screenshot'} loading="lazy" />
          </button>
        ))}
      </div>

      {/* Portalled to body: glass panels use backdrop-filter, which makes them
          the containing block for fixed children — rendered in place, the
          lightbox pins to the panel instead of the screen. */}
      {open &&
        createPortal(
          <div className="rt-ana-layer" onClick={() => setOpen(null)} role="presentation">
            <div
              className="rt-ana-light"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-label="Build screenshot"
            >
              <img src={src(open)} alt={open.caption || 'Build screenshot'} />
              <p className="rt-ana-lab-rg rt-ana-tm">
                {open.caption || 'Build screenshot'}
                {open.ts ? ` · ${when(open.ts)}` : ''}
              </p>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};

export default ShotStrip;
