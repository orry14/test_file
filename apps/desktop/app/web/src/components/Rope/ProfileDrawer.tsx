import React, { useRef } from 'react';
import { X, Lock, ArrowRight } from 'lucide-react';
import { Pill, ClimbCurve, PromptMixBar } from '@components/common';
import { useLockBodyScroll } from '@hooks/useLockBodyScroll';
import { useFocusTrap } from '@hooks/useFocusTrap';
import { CHECKIN } from './meta';
import { usd, timeAgo } from '@utils/format';
import type { DevSnapshot } from '@appTypes/models';

interface ProfileDrawerProps {
  dev: DevSnapshot;
  onClose: () => void;
}

const SectionHeading: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="eyebrow mt-6 mb-2.5">{children}</div>
);

export const ProfileDrawer: React.FC<ProfileDrawerProps> = ({ dev, onClose }) => {
  const s = dev.signals ?? {};
  const panelRef = useRef<HTMLDivElement>(null);
  useLockBodyScroll();
  useFocusTrap(panelRef, onClose);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end animate-fade-in"
      style={{ background: 'rgba(0,0,0,0.5)' }}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${dev.name} · profile`}
        className="glass-dropdown w-[min(560px,100%)] h-full overflow-y-auto p-6 md:p-7 tab-slide-right-enter scrollbar-hide"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-5">
          <div className="flex items-center gap-3">
            <div
              className="w-12 h-12 rounded-full flex items-center justify-center n-h4"
              style={{ background: 'var(--color-primary-bg)', color: 'var(--color-primary-light)' }}
            >
              {dev.initials}
            </div>
            <div>
              <h2 className="h-title" style={{ fontSize: 26 }}>
                {dev.name}
              </h2>
              <div className="n-label-regular text-text-muted mt-1">
                {dev.role} · last active {timeAgo(dev.lastActivity)}
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="w-9 h-9 rounded-lg border border-white/10 text-text-muted flex items-center justify-center hover:text-text-primary hover:border-primary-border"
          >
            <X size={16} />
          </button>
        </div>

        <SectionHeading>The climb · asking → verifying</SectionHeading>
        <ClimbCurve current={s.climbStage} />
        <p className="n-label-regular text-text-secondary mt-2">
          Growth is movement along this curve, against your own history — never a rank.
        </p>

        <SectionHeading>Judgment basket · §08</SectionHeading>
        <PromptMixBar mix={s.promptMix} />
        <div className="grid grid-cols-3 gap-2.5 mt-3.5">
          <div className="n-card-subtle !p-3">
            <div className="n-label-regular text-text-muted">Leverage ratio</div>
            <div className="h-title mt-0.5" style={{ fontSize: 22 }}>
              {(s.leverageRatio ?? 0).toFixed(2)}
            </div>
          </div>
          <div className="n-card-subtle !p-3">
            <div className="n-label-regular text-text-muted">Closure rate</div>
            <div className="h-title mt-0.5" style={{ fontSize: 22 }}>
              {Math.round((s.closureRate ?? 0) * 100)}%
            </div>
          </div>
          <div className="n-card-subtle !p-3">
            <div className="n-label-regular text-text-muted">Anchors placed</div>
            <div className="h-title mt-0.5" style={{ fontSize: 22 }}>
              {s.anchorAdoption ?? 0}
            </div>
          </div>
        </div>
        {s.divergenceFlag && (
          <div
            className="rounded-xl px-3.5 py-3 mt-3 n-p3 text-accent-amber"
            style={{ background: 'var(--color-accent-amber-bg)', border: '1px solid var(--color-accent-amber-border)' }}
          >
            Divergence flag — tokens up while closure and outcomes stay flat. Routed privately as a nudge, never a score.
          </div>
        )}

        <SectionHeading>Sessions · Tier-1 summaries</SectionHeading>
        <div className="space-y-2.5">
          {(dev.sessions ?? []).map((se) =>
            se.private ? (
              <div
                key={se.sessionId}
                className="rounded-xl bg-white/5 px-3.5 py-3 flex items-center gap-2.5 n-p3 text-text-secondary"
              >
                <Lock size={15} className="text-text-muted" /> Private session · content hidden by consent
              </div>
            ) : (
              <div key={se.sessionId} className="n-card-subtle">
                <div className="flex items-baseline justify-between">
                  <span className="n-h4 text-text-primary">{se.title}</span>
                  <Pill tone="pink">{usd(se.costUsd)}</Pill>
                </div>
                <p className="n-p3 text-text-secondary my-2">{se.description}</p>
                {(se.subTasks ?? []).map((t, i) => (
                  <div
                    key={i}
                    className="flex justify-between n-label-regular text-text-muted py-1 border-t border-dashed border-white/10"
                  >
                    <span>{t.summary}</span>
                    <span>{usd(t.costUsd, true)}</span>
                  </div>
                ))}
              </div>
            ),
          )}
          {dev.privateSessionCount ? (
            <div className="rounded-xl bg-white/5 px-3.5 py-3 flex items-center gap-2.5 n-p3 text-text-secondary">
              <Lock size={15} className="text-text-muted" /> {dev.privateSessionCount} private ·{' '}
              {usd(dev.privateTotalCostUsd ?? 0)} total (cost only)
            </div>
          ) : null}
        </div>

        {dev.checkins?.length ? (
          <>
            <SectionHeading>Check-ins</SectionHeading>
            <div>
              {dev.checkins.map((c, i) => {
                const ci = CHECKIN[c.type];
                return (
                  <div key={i} className="flex gap-3 py-2 border-b border-white/5">
                    <Pill tone={ci.tone}>{ci.label}</Pill>
                    <div>
                      <div className="n-p3 text-text-primary">{c.text}</div>
                      <div className="n-label-regular text-text-muted mt-1">{timeAgo(c.ts)}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : null}

        <SectionHeading>What left my machine</SectionHeading>
        <div className="n-p3 text-text-secondary space-y-1">
          {(dev.sessions ?? [])
            .filter((se) => !se.private)
            .map((se) => (
              <div key={se.sessionId} className="flex items-center gap-2 py-1">
                <ArrowRight size={14} className="text-text-muted shrink-0" /> {se.title} — title, cost,{' '}
                {(se.subTasks ?? []).length} sub-task summaries
              </div>
            ))}
          <div className="flex items-center gap-2 py-1 text-success">
            <Lock size={14} className="shrink-0" /> Raw transcripts + prompt bodies — never sent (Tier 0)
          </div>
        </div>
      </div>
    </div>
  );
};

export default ProfileDrawer;
