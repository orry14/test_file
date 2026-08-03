import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Loader2 } from 'lucide-react';
import { ApiError, platformApi, type ApiPlatformOrg } from '@services/api';

const FIELD =
  'w-24 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-sm text-text-primary outline-none transition-colors focus:border-primary-border';
const BTN =
  'inline-flex h-9 items-center justify-center rounded-lg bg-primary px-3 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60';

/**
 * Platform — seat limits, across every org.
 *
 * Operator-only, and gated by the API rather than by anything here: the routes
 * 404 for anyone not on `AUTH_PLATFORM_OPERATOR_EMAILS`. This page asks
 * `/platform/me` first purely so it can render "not available" instead of an
 * error card for the customer admins who will never see the nav entry anyway.
 *
 * Seat limits are deliberately not self-serve — an org admin who can raise
 * their own ceiling doesn't have one — so this is the only in-product way to
 * change them. `pnpm org:seats` does the same job from a terminal.
 */
const OrgRow: React.FC<{ org: ApiPlatformOrg; onSaved: (next: ApiPlatformOrg) => void }> = ({
  org,
  onSaved,
}) => {
  const [value, setValue] = useState(String(org.seats.limit));
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setValue(String(org.seats.limit)), [org.seats.limit]);

  const next = Number(value);
  const dirty = Number.isInteger(next) && next >= 1 && next !== org.seats.limit;
  const over = org.seats.used > org.seats.limit;

  const save = async (): Promise<void> => {
    if (!dirty || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await platformApi.setSeatLimit(org.id, next));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-3 rounded-xl border border-white/[0.06] bg-white/[0.03] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="n-p3-medium text-text-primary">{org.name}</p>
        <p className="n-label-regular text-text-muted">
          {org.seats.used} of {org.seats.limit} seats used
          {over && <span className="text-error"> · over limit</span>}
        </p>
        <p className="n-label-regular text-text-dim">
          {org.seats.active} active · {org.seats.invited} on roster · {org.seats.pending} invited
        </p>
      </div>

      <div className="flex items-center gap-2">
        <label htmlFor={`seats-${org.id}`} className="n-label-regular text-text-secondary">
          Seats
        </label>
        <input
          id={`seats-${org.id}`}
          type="number"
          min={1}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void save()}
          className={FIELD}
        />
        <button type="button" className={BTN} onClick={() => void save()} disabled={!dirty || busy}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : saved ? <Check size={14} /> : 'Save'}
        </button>
      </div>

      {error && (
        <p className="flex items-center gap-1.5 n-label-regular text-error">
          <AlertTriangle size={13} /> {error}
        </p>
      )}
    </li>
  );
};

export const Platform: React.FC = () => {
  const [orgs, setOrgs] = useState<ApiPlatformOrg[] | null>(null);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const { operator } = await platformApi.me();
        setAllowed(operator);
        if (operator) setOrgs(await platformApi.listOrgs());
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Could not load organizations.');
        setAllowed(false);
      }
    })();
  }, []);

  const replace = (next: ApiPlatformOrg): void =>
    setOrgs((prev) => (prev ?? []).map((o) => (o.id === next.id ? next : o)));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <p className="eyebrow">Platform</p>
        <h1 className="h-title text-text-primary">Seats, across every org.</h1>
        <p className="n-p2 mt-1 text-text-secondary">
          A seat is anyone active or on the roster, plus any invitation still outstanding. Raising a
          limit here is the only way it changes — customer admins cannot raise their own.
        </p>
      </div>

      {allowed === null && !error && (
        <p className="n-p3 text-text-muted">
          <Loader2 size={14} className="mr-2 inline animate-spin" />
          Loading…
        </p>
      )}

      {allowed === false && (
        <p className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 n-p3 text-text-secondary">
          {error ?? 'This page is for platform operators.'}
        </p>
      )}

      {orgs && (
        <ul className="flex flex-col gap-2">
          {orgs.map((o) => (
            <OrgRow key={o.id} org={o} onSaved={replace} />
          ))}
        </ul>
      )}
    </div>
  );
};

export default Platform;
