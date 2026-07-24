import React, { useEffect, useMemo } from 'react';
import { X } from 'lucide-react';
import type { ApiDevSnapshot, RopeCheckinType } from '@services/api';

/**
 * Team-analytics profile expansion — the centered "who is this, right now"
 * modal the Ropeteam app opens on a member: a Right-now line, their projects,
 * recent sessions (project · when · cost), and recent check-ins. Titles and
 * numbers only; never a prompt body or a raw transcript.
 *
 * Dedicated to this page — the shared MemberDrawer keeps its own layout.
 */

const fmtUsd = (n: number) => `$${(n || 0).toFixed(2)}`;

const clock = (iso?: string | null): string =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

/** "14 Jul, 21:59" — the recent-session timestamp shape from the app. */
const sessionWhen = (iso?: string): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${clock(iso)}`;
};

const timeAgo = (iso?: string | null): string => {
  if (!iso) return 'never';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
};

const initials = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length >= 2 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
};

const PRESENCE_DOT: Record<'active' | 'idle' | 'away', string> = {
  active: '#22c55e',
  idle: '#f59e0b',
  away: '#5b5563',
};

/** Check-in kinds → the app's badge labels/tones (WIN / WORKING ON / …). */
const CHECKIN_BADGE: Record<RopeCheckinType, { label: string; className: string; style?: React.CSSProperties }> = {
  win: { label: 'WIN', className: 'text-success', style: { background: 'var(--color-success-bg)', border: '1px solid var(--color-success-border)' } },
  doing: { label: 'WORKING ON', className: 'text-tag-blue', style: { background: 'var(--color-tag-blue-bg)', border: '1px solid var(--color-tag-blue-border)' } },
  blocker: { label: 'BLOCKER', className: 'text-error', style: { background: 'var(--color-error-bg)', border: '1px solid var(--color-error-border)' } },
  note: { label: 'NOTE', className: 'text-text-secondary', style: { background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)' } },
};

const SectionLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="mb-2.5 n-label-regular uppercase tracking-wide text-text-muted">{children}</p>
);

export const ProfileModal: React.FC<{ dev: ApiDevSnapshot | null; onClose: () => void }> = ({
  dev,
  onClose,
}) => {
  useEffect(() => {
    if (!dev) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [dev, onClose]);

  const presence: 'active' | 'idle' | 'away' = dev
    ? (['active', 'idle', 'away'] as const).includes(dev.status as 'active' | 'idle' | 'away')
      ? (dev.status as 'active' | 'idle' | 'away')
      : 'away'
    : 'away';

  // Recent sessions newest-first; projects derived from live + session set.
  const sessions = useMemo(
    () =>
      [...(dev?.sessions ?? [])]
        .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
        .slice(0, 12),
    [dev],
  );
  const projects = useMemo(() => {
    const set = new Set<string>();
    if (dev?.live?.project) set.add(dev.live.project);
    for (const s of dev?.sessions ?? []) if (s.project) set.add(s.project);
    return [...set].slice(0, 8);
  }, [dev]);
  const checkins = useMemo(
    () =>
      [...(dev?.checkins ?? [])]
        .sort((a, b) => (b.ts ?? '').localeCompare(a.ts ?? ''))
        .slice(0, 8),
    [dev],
  );

  if (!dev) return null;

  const rightNow =
    dev.live?.text || (presence === 'active' ? 'Working…' : 'No active session right now.');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade-in"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(2px)' }}
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${dev.name} · profile`}
        className="glass-dropdown scrollbar-hide flex max-h-[86vh] w-[min(760px,100%)] flex-col overflow-y-auto rounded-2xl p-6 md:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            {dev.avatarDataUrl ? (
              <img
                src={dev.avatarDataUrl}
                alt=""
                className="h-12 w-12 shrink-0 rounded-full object-cover"
              />
            ) : (
              <span
                className="grid h-12 w-12 shrink-0 place-items-center rounded-full n-h4"
                style={{ background: 'var(--color-primary-bg)', color: 'var(--color-primary-light)' }}
              >
                {dev.initials || initials(dev.name)}
              </span>
            )}
            <div className="flex flex-col">
              <span className="n-h3 text-text-primary">{dev.name}</span>
              <span className="mt-0.5 flex items-center gap-1.5 n-label-regular text-text-muted">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ background: PRESENCE_DOT[presence] }}
                />
                {presence} · {dev.role} · updated {timeAgo(dev.lastActivity)}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-white/10 text-text-muted transition-colors hover:border-primary-border hover:text-text-primary"
          >
            <X size={16} />
          </button>
        </div>

        {/* Right now */}
        <div className="mt-6">
          <SectionLabel>Right now</SectionLabel>
          <p className="n-p2 text-text-primary">
            {rightNow}
            {dev.live?.project && (
              <span className="ml-2 n-label-regular text-text-muted">({dev.live.project})</span>
            )}
          </p>
        </div>

        {/* Projects */}
        {projects.length > 0 && (
          <div className="mt-6">
            <SectionLabel>Projects</SectionLabel>
            <div className="flex flex-wrap gap-1.5">
              {projects.map((p) => (
                <span
                  key={p}
                  className="rounded-full border border-white/10 bg-white/5 px-3 py-1 n-label-regular text-text-secondary"
                >
                  {p}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Recent sessions */}
        <div className="mt-6">
          <SectionLabel>Recent sessions</SectionLabel>
          {sessions.length === 0 ? (
            <p className="n-label-regular text-text-dim">No sessions synced yet.</p>
          ) : (
            <div className="flex flex-col">
              {sessions.map((se) => (
                <div
                  key={se.sessionId}
                  className="flex items-baseline justify-between gap-4 border-b border-white/5 py-2 last:border-b-0"
                >
                  <span className="min-w-0 flex-1 truncate n-p3 text-text-primary">
                    {se.private ? 'Private session' : se.title ?? 'Untitled session'}
                  </span>
                  <span className="flex shrink-0 items-center gap-3 n-label-regular tabular-nums text-text-muted">
                    {se.project && <span className="text-text-secondary">{se.project}</span>}
                    <span>{sessionWhen(se.startedAt ?? se.endedAt)}</span>
                    <span className="font-semibold text-success">{fmtUsd(se.costUsd)}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Recent check-ins */}
        <div className="mt-6">
          <SectionLabel>Recent check-ins</SectionLabel>
          {checkins.length === 0 ? (
            <p className="n-label-regular text-text-dim">No check-ins yet.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {checkins.map((c, i) => {
                const b = CHECKIN_BADGE[c.type];
                return (
                  <div key={i} className="flex items-center gap-3">
                    <span
                      className={`shrink-0 rounded-md px-2 py-0.5 n-label-medium uppercase tracking-wide ${b.className}`}
                      style={b.style}
                    >
                      {b.label}
                    </span>
                    <span className="min-w-0 flex-1 truncate n-p3 text-text-secondary">{c.text}</span>
                    <span className="shrink-0 n-label-regular tabular-nums text-text-muted">
                      {sessionWhen(c.ts)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ProfileModal;
