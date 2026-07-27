import React from 'react';
import clsx from 'clsx';
import { Flag, Trophy, StickyNote, Activity, Lock, Anchor, ShieldCheck, AlertTriangle } from 'lucide-react';
import { Pill, Sparkline } from '@components/common';
import { STAGE_TONE, STATUS_DOT, CHECKIN } from './meta';
import { usd, tok } from '@utils/format';
import type { DevSnapshot } from '@appTypes/models';

const ICONS = { Flag, Trophy, StickyNote, Activity } as const;

interface DevCardProps {
  dev: DevSnapshot;
  onOpen: (dev: DevSnapshot) => void;
  /** True when this is the signed-in viewer's own card. */
  isYou?: boolean;
}

export const DevCard: React.FC<DevCardProps> = ({ dev, onOpen, isYou = false }) => {
  const w = dev.windows;
  const blocker = (dev.checkins ?? []).find((c) => c.type === 'blocker');
  const diverging = !!dev.signals?.divergenceFlag;
  const alert = diverging || !!blocker;
  const latest = (dev.checkins ?? [])[dev.checkins.length - 1];
  const anchors = dev.signals?.anchorAdoption ?? 0;

  let blurb: React.ReactNode = null;
  if (dev.live) {
    blurb = (
      <div className="mt-3 rounded-xl bg-white/5 border-l-2 border-success px-3 py-2.5">
        <Pill tone="success">
          <span className="rope-dot rope-dot--active" /> live
        </Pill>
        <p className="n-p3 text-text-secondary mt-1.5">{dev.live.text}</p>
      </div>
    );
  } else if (blocker) {
    blurb = (
      <div
        className="mt-3 rounded-xl border-l-2 border-error px-3 py-2.5"
        style={{ background: 'var(--color-error-bg)' }}
      >
        <Pill tone="danger">
          <Flag size={12} /> blocker
        </Pill>
        <p className="n-p3 text-text-secondary mt-1.5">{blocker.text}</p>
      </div>
    );
  } else if (latest) {
    const c = CHECKIN[latest.type];
    const Icon = ICONS[c.icon as keyof typeof ICONS];
    blurb = (
      <div className="mt-3 rounded-xl bg-white/5 px-3 py-2.5">
        <Pill tone={c.tone}>
          <Icon size={12} /> {c.label}
        </Pill>
        <p className="n-p3 text-text-secondary mt-1.5">{latest.text}</p>
      </div>
    );
  } else if (dev.privateSessionCount) {
    blurb = (
      <div className="mt-3 rounded-xl bg-white/5 px-3 py-2.5 flex items-center gap-2 n-p3 text-text-secondary">
        <Lock size={15} className="text-text-muted" /> {dev.privateSessionCount} private session ·{' '}
        {usd(dev.privateTotalCostUsd ?? 0)} (content hidden)
      </div>
    );
  }

  const sparkTone = alert ? 'danger' : dev.status === 'away' ? 'muted' : 'pink';
  const hasChips = isYou || dev.sharesFirst || (diverging && !blocker);

  return (
    <button
      onClick={() => onOpen(dev)}
      aria-label={`Open ${dev.name}'s profile`}
      className={clsx(
        'n-card-hover text-left w-full card-glow-soft cursor-pointer',
        'outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        alert && 'border-error/40',
      )}
      style={{
        borderColor: alert ? 'var(--color-error-border)' : undefined,
        boxShadow: isYou ? 'inset 0 0 0 1px var(--color-primary-border)' : undefined,
        ['--tw-ring-color' as string]: 'var(--color-primary-light)',
      }}
    >
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-full flex items-center justify-center n-label-semibold shrink-0"
            style={{ background: 'var(--color-primary-bg)', color: 'var(--color-primary-light)' }}
          >
            {dev.initials}
          </div>
          <div>
            <div className="n-h4 text-text-primary">{dev.name}</div>
            <div className="n-label-regular text-text-muted mt-0.5">{dev.role}</div>
          </div>
        </div>
        <span className="n-label-regular text-text-secondary flex items-center gap-1.5 whitespace-nowrap">
          <span className={STATUS_DOT[dev.status]} /> {dev.status}
        </span>
      </div>

      {hasChips && (
        <div className="flex flex-wrap gap-1.5 mt-2.5">
          {isYou && <Pill tone="pink">you</Pill>}
          {dev.sharesFirst && (
            <Pill tone="pink">
              <ShieldCheck size={11} /> shares first
            </Pill>
          )}
          {diverging && !blocker && (
            <Pill tone="danger">
              <AlertTriangle size={11} /> belay
            </Pill>
          )}
        </div>
      )}

      {blurb}

      <div className="mt-3">
        <Sparkline trail={dev.trail} tone={sparkTone} />
      </div>

      <div className="flex items-center justify-between mt-1.5">
        <Pill tone={dev.signals?.climbStage ? STAGE_TONE[dev.signals.climbStage] : 'neutral'}>
          {dev.signals?.climbStage ?? '—'}
        </Pill>
        <span className="n-label-medium text-text-secondary flex items-center gap-1.5">
          {anchors > 0 && <Anchor size={12} className="text-primary-light" />}
          closure {Math.round((dev.signals?.closureRate ?? 0) * 100)}%
          {anchors > 0 ? ` · ${anchors} anchors` : ''}
        </span>
      </div>

      <div className="n-label-regular text-text-muted mt-2.5 pt-2.5 border-t border-white/5">
        fuel · {usd(w.today.cost)} today · {tok(w.today.tokens)} tok · {w.today.prompts} prompts · wk{' '}
        {usd(w.week.cost)}
      </div>
    </button>
  );
};

export default DevCard;
