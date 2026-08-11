import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PersonAvatar } from '../overview/avatar.js';
import { CheckIcon, ChevronDownIcon, XIcon } from './icons.js';
import type { TeamsPageMember, TeamsPageTeam } from './types.js';

/* Shared button recipes — the same token classes the web's Settings/Tasks pages use. */
export const BTN_PRIMARY =
  'inline-flex h-11 items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-70';
export const BTN_SECONDARY =
  'inline-flex h-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-70';
export const BTN_XS_SECONDARY =
  'inline-flex h-[26px] items-center justify-center rounded-md border border-white/10 bg-white/5 px-2 text-xs font-medium text-text-secondary transition-colors hover:bg-white/10 hover:text-text-primary';
export const BTN_XS_DANGER =
  'inline-flex h-[26px] items-center justify-center rounded-md bg-error px-2 text-xs font-medium text-white transition-[filter] hover:brightness-110';

/** The colour at a lower opacity — stands in for the web's hex-math withAlpha. */
export const mix = (color: string, pct: number): string =>
  `color-mix(in srgb, ${color} ${pct}%, transparent)`;

// Deterministic tint when a team doesn't carry its own — the same grey ramp
// the Overview graph uses, so a team reads as one colour everywhere.
const TEAM_COLORS = ['#adadad', '#8a8a8a', '#676767', '#4f4f4f', '#c9c9c9'];
const hashStr = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
};
export const teamColor = (team: TeamsPageTeam): string =>
  team.color ?? TEAM_COLORS[hashStr(team.id) % TEAM_COLORS.length];

/** On-theme monogram (1–2 letters) in place of an emoji. */
export const teamInitials = (name: string): string => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : name.slice(0, 2);
  return letters.toUpperCase();
};

export const emailIsValid = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

/** Overlapping avatar row for a team card. */
export const AvatarStack: React.FC<{ members: TeamsPageMember[]; max?: number }> = ({
  members,
  max = 4,
}) => {
  if (members.length === 0) return null;
  const shown = members.slice(0, max);
  const extra = members.length - shown.length;
  return (
    <div className="flex shrink-0 items-center">
      {shown.map((m) => (
        <span key={m.id} className="-ml-2 shrink-0 rounded-full ring-2 ring-surface first:ml-0">
          <PersonAvatar name={m.name} avatarUrl={m.avatarUrl ?? undefined} size={22} />
        </span>
      ))}
      {extra > 0 && (
        <span className="-ml-2 grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full bg-white/10 ring-2 ring-surface n-label-regular text-text-secondary">
          +{extra}
        </span>
      )}
    </div>
  );
};

/** Tiny axis-free trend line with an area fill — the web card drew this with
 *  chart.js; the package draws its own SVG so neither app ships a chart dep. */
const Sparkline: React.FC<{ values: number[]; color: string }> = ({ values, color }) => {
  const w = 80;
  const h = 40;
  const pad = 3;
  const pts = values.length === 1 ? [values[0], values[0]] : values;
  const max = Math.max(...pts);
  const min = Math.min(...pts);
  const span = max - min || 1;
  const step = (w - pad * 2) / (pts.length - 1);
  const xy = pts.map((v, i) => [pad + i * step, h - pad - ((v - min) / span) * (h - pad * 2)]);
  const line = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${pad},${h - pad} ${line} ${(w - pad).toFixed(1)},${h - pad}`;
  return (
    <svg width="100%" height="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <polygon points={area} fill={mix(color, 15)} />
      <polyline
        points={line}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};

interface StatVitalCardProps {
  icon: React.ReactNode;
  label: string;
  value: string | number;
  caption: string;
  accent: string;
  accentBg: string;
  accentBorder: string;
  sparkline: number[];
}

/** One summary-strip "vitals" tile — icon badge, mini sparkline, big number, label, caption. */
export const StatVitalCard: React.FC<StatVitalCardProps> = ({
  icon,
  label,
  value,
  caption,
  accent,
  accentBg,
  accentBorder,
  sparkline,
}) => (
  <div className="group relative flex flex-col gap-2.5 overflow-hidden rounded-2xl border border-white/10 bg-white/5 p-4 text-left">
    <div className="flex items-start justify-between gap-2">
      <div
        className="grid h-8 w-8 shrink-0 place-items-center rounded-md border"
        style={{ backgroundColor: accentBg, borderColor: accentBorder, color: accent }}
      >
        {icon}
      </div>
      <div className="h-10 w-20 shrink-0">
        <Sparkline values={sparkline} color={accent} />
      </div>
    </div>
    <div>
      <span className="h-title text-text-primary">{value}</span>
      <p className="n-label-medium uppercase tracking-wide text-text-secondary">{label}</p>
    </div>
    <p className="mt-auto truncate n-label-regular text-text-muted">{caption}</p>
  </div>
);

interface ModalProps {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}

/** Lightweight themed modal — dimmed backdrop + elevated card. Portaled to
 *  <body> wearing rt-teams-layer, so it escapes any backdrop-filter ancestor
 *  and still sits inside the desktop's preflight scope. */
export const Modal: React.FC<ModalProps> = ({ title, onClose, children }) =>
  createPortal(
    <div
      className="rt-teams-layer fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="flex max-h-[88vh] w-full max-w-md flex-col overflow-y-auto rounded-2xl border border-white/10 bg-card-elevated p-6 shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="n-h4 text-text-primary">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-8 w-8 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-text-primary"
          >
            <XIcon size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );

export interface RoleOption {
  value: string;
  label: string;
}

/** Row height estimate for the flip-above decision, before the menu has rendered. */
const OPTION_ROW_PX = 32;
const MENU_MAX_PX = 288;

/**
 * The web's custom dark dropdown, carried over so the role picker doesn't fall
 * back to OS-chromed <select>. The open panel is portaled to <body> with fixed
 * positioning (in-flow it gets clipped by the scrolling member list); the
 * portal wears rt-teams-layer for the desktop's preflight scope.
 */
export const RoleSelect: React.FC<{
  value: string;
  onChange: (value: string) => void;
  options: RoleOption[];
  ariaLabel?: string;
  triggerClassName: string;
}> = ({ value, onChange, options, ariaLabel, triggerClassName }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<React.CSSProperties | null>(null);

  const place = () => {
    const r = rootRef.current?.getBoundingClientRect();
    if (!r) return;
    const estimated = Math.min(MENU_MAX_PX, options.length * OPTION_ROW_PX + 12);
    const spaceBelow = window.innerHeight - r.bottom;
    const flip = spaceBelow < estimated + 8 && r.top > spaceBelow;
    setPos({
      position: 'fixed',
      left: Math.max(8, Math.min(r.left, window.innerWidth - 8 - r.width)),
      minWidth: r.width,
      width: 'max-content',
      maxWidth: 'calc(100vw - 16px)',
      ...(flip ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
    });
  };

  useLayoutEffect(() => {
    if (open) place();
    else setPos(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (rootRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      place();
    };
    document.addEventListener('mousedown', onClickOutside);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', onClickOutside);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const current = options.find((o) => o.value === value);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        className={`flex items-center text-left transition-colors focus:outline-none ${triggerClassName}`}
      >
        <span className="min-w-0 flex-1 truncate">{current?.label ?? value}</span>
      </button>
      <ChevronDownIcon
        size={13}
        className={`pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`}
      />
      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={pos}
            className="rt-teams-layer z-[60] max-h-72 overflow-y-auto rounded-xl border border-white/10 bg-card-elevated p-1.5 shadow-xl"
          >
            {options.map((o) => {
              const isActive = o.value === value;
              return (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  onClick={() => {
                    onChange(o.value);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left n-label-medium transition-colors hover:bg-white/10 ${
                    isActive ? 'bg-white/5 text-text-primary' : 'text-text-secondary'
                  }`}
                >
                  <span className="truncate">{o.label}</span>
                  {isActive && <CheckIcon size={14} strokeWidth={2} className="shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
};
