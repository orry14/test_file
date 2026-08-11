import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Circle, RefreshCw } from 'lucide-react';
import { twinApi, ApiError, type ApiCheckinDigest, type ApiCheckinDigestEntry } from '@services/api';
import { LoadingState } from '@components/Feedback/LoadingState';

/**
 * Edo's admin check-in digest — the "summarize / escalate" view. Reads the real
 * digest (GET /api/twin/checkins/digest): every member's check-in status, with
 * blocked members surfaced first. Qualitative by design (Goodhart): status +
 * the member's own summary + blockers, never a productivity score.
 */

type Status = ApiCheckinDigestEntry['status'];

const STATUS_CHIP: Record<Status, { label: string; cls: string; Icon: typeof Circle }> = {
  blocked: {
    label: 'Blocked',
    cls: 'border-error-border bg-error-bg text-error',
    Icon: AlertTriangle,
  },
  done: {
    label: 'Done',
    cls: 'border-success-border bg-success-bg text-success',
    Icon: CheckCircle2,
  },
  in_progress: {
    label: 'In progress',
    cls: 'border-primary-border bg-primary-bg text-primary-light',
    Icon: Clock,
  },
  not_checked_in: {
    label: 'Not checked in',
    cls: 'border-white/10 bg-white/5 text-text-muted',
    Icon: Circle,
  },
};

const StatusChip: React.FC<{ status: Status }> = ({ status }) => {
  const { label, cls, Icon } = STATUS_CHIP[status];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${cls}`}
    >
      <Icon size={12} strokeWidth={2.5} />
      {label}
    </span>
  );
};

/** `embedded` = rendered as a tab inside the Ropeteam page, which owns the page
 *  header. The Refresh action stays — it's the only way to re-pull the digest. */
export const Digest: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const [digest, setDigest] = useState<ApiCheckinDigest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    twinApi
      .digest()
      .then((d) => {
        setDigest(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the digest'))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const checkedInEntries = digest?.entries.filter((e) => e.checkedIn) ?? [];
  const notCheckedIn = digest?.entries.filter((e) => e.status === 'not_checked_in') ?? [];

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        {embedded ? (
          <p className="text-sm text-text-secondary">
            What the team said — summarized, with blockers surfaced.{' '}
            <span className="text-text-muted">No scores. Just what needs you.</span>
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="eyebrow">Team digest</p>
            <h1 className="h-title text-text-primary">Today’s check-ins.</h1>
            <p className="n-p2 mt-1 text-text-secondary">
              What the team said — summarized, with blockers surfaced.{' '}
              <span className="text-text-muted">No scores. Just what needs you.</span>
            </p>
          </div>
        )}
        <button
          type="button"
          onClick={load}
          className="inline-flex h-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-60"
          disabled={loading}
        >
          <RefreshCw size={15} className={`mr-2 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-error-border bg-error-bg px-4 py-3 text-sm text-error">
          {error}
        </div>
      )}

      {/* Coverage stats */}
      {digest && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Roster" value={digest.stats.total} tone="muted" />
          <Stat label="Checked in" value={digest.stats.checkedIn} tone="success" />
          <Stat label="Blocked" value={digest.stats.blocked} tone="error" />
          <Stat label="Not checked in" value={digest.stats.notCheckedIn} tone="muted" />
        </div>
      )}

      {/* Escalations — needs your attention */}
      {digest && (
        <section className="flex flex-col gap-3 rounded-2xl border border-error-border/40 bg-error-bg/40 p-5 md:p-6">
          <div className="flex items-center gap-2">
            <AlertTriangle size={18} className="text-error" />
            <h2 className="n-h4 text-text-primary">Needs your attention ({digest.escalations.length})</h2>
          </div>
          {digest.escalations.length === 0 ? (
            <p className="text-sm text-text-secondary">Nobody’s blocked right now.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {digest.escalations.map((e) => (
                <li
                  key={e.memberId}
                  className="flex flex-col gap-1 rounded-xl border border-white/[0.06] bg-white/[0.03] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-text-primary">{e.name}</span>
                    <StatusChip status={e.status} />
                  </div>
                  {e.blockers.map((b, i) => (
                    <p key={i} className="text-xs font-medium text-error">
                      {b.text}
                    </p>
                  ))}
                  {e.summary && <p className="text-xs text-text-muted">{e.summary}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Checked-in members */}
      {digest && checkedInEntries.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="n-h4 text-text-primary">Checked in ({checkedInEntries.length})</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {checkedInEntries.map((e) => (
              <div
                key={e.memberId}
                className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-white/5 p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-text-primary">{e.name}</span>
                  <StatusChip status={e.status} />
                </div>
                {e.summary && <p className="text-sm text-text-secondary">{e.summary}</p>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Not checked in — muted roll-up */}
      {digest && notCheckedIn.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
            Not checked in yet ({notCheckedIn.length})
          </h2>
          <p className="text-xs text-text-muted">
            {notCheckedIn.map((e) => e.name).join(' · ')}
          </p>
        </section>
      )}

      {loading && !digest && <LoadingState label="Loading the digest…" />}

      <p className="text-xs text-text-muted">
        Built from each member’s own check-in — a summary of what’s happening and what’s blocked,
        never a ranking or productivity score.
      </p>
    </div>
  );
};

const TONE: Record<string, string> = {
  success: 'text-success',
  error: 'text-error',
  muted: 'text-text-primary',
};

const Stat: React.FC<{ label: string; value: number; tone: keyof typeof TONE }> = ({
  label,
  value,
  tone,
}) => (
  <div className="flex flex-col gap-1 rounded-2xl border border-white/10 bg-white/5 p-4">
    <span className={`n-h2 ${TONE[tone]}`}>{value}</span>
    <span className="text-xs font-medium text-text-muted">{label}</span>
  </div>
);

export default Digest;
