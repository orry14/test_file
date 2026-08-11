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
      <div className="mt-2.5 flex flex-wrap gap-2">
        {usable.map((sh, i) => (
          <button
            key={(sh.sessionId ?? '') + sh.ts + i}
            type="button"
            onClick={() => setOpen(sh)}
            title={sh.caption || 'Build screenshot'}
            className="overflow-hidden rounded-lg border border-white/10 leading-none transition-all hover:-translate-y-px hover:border-primary-border"
            style={{ cursor: 'zoom-in' }}
          >
            <img
              src={src(sh)}
              alt={sh.caption || 'Build screenshot'}
              loading="lazy"
              className="block h-[74px] w-auto max-w-[180px] object-cover"
            />
          </button>
        ))}
      </div>

      {/* Portalled to body: glass panels use backdrop-filter, which makes them
          the containing block for fixed children — rendered in place, the
          lightbox pins to the panel instead of the screen. */}
      {open &&
        createPortal(
          <div
            className="rt-ana-layer fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
            onClick={() => setOpen(null)}
            role="presentation"
          >
            <div
              className="flex max-h-[86vh] w-fit max-w-[min(880px,92vw)] flex-col gap-2.5 rounded-2xl border border-white/10 bg-card-elevated p-3.5 shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-label="Build screenshot"
            >
              <img
                src={src(open)}
                alt={open.caption || 'Build screenshot'}
                className="max-h-[calc(86vh-70px)] max-w-full rounded-xl object-contain"
              />
              <p className="n-label-regular text-text-muted">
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
