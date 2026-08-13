import React, { useEffect, useState } from 'react';
import { orgsApi, type ApiOrgBranding } from '@services/api';
import {
  Mail,
  SquareKanban,
  GitBranch,
  Check,
  Plus,
  RefreshCw,
  DownloadCloud,
  Loader2,
  type LucideIcon,
} from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectCurrentUser, selectIsAdmin } from '@store/slices/userSlice';
import { selectIsDemo } from '@store/slices/appMetaSlice';
import { extractFromSource, type ExtractSource } from '@store/slices/extractedActivitySlice';
import { integrationsApi } from '@services/api';
import { useToast } from '@components/Feedback/ToastProvider';
import { timeAgo } from '@components/Dashboard/statusMeta';
import { useShowCost, setShowCost } from '@data/showCost';
import { cssVar, withAlpha } from '@services/theme';

/**
 * Settings — the signed-in member's own account surface, reached from the gear
 * in the top bar rather than the nav rail. It's a set-once-and-forget page, so
 * it doesn't earn a rail slot next to the things you open daily.
 *
 * Two sections today: Integrations, and Display — where cost is turned on. Add
 * further sections (profile, notifications, theme) as siblings under the header.
 *
 * Member Integrations (FR-4.x): the sources that feed a member's day. Connecting
 * one lets the app ingest work automatically — status is generated from real
 * activity, never a form.
 *
 * Two behaviours, chosen at runtime by the API's dataMode:
 *
 *  • REAL mode — cards reflect the user's actual gmail/jira connection flags
 *    from GET /api/integrations/status (bitbucket has no server flag yet, so it
 *    shows not connected). Connect / Extract / Disconnect aren't wired to the
 *    backend OAuth + ingestion endpoints yet, so they show an honest
 *    "not available yet" notice — nothing is faked or fabricated.
 *
 *  • DEMO mode — the showcase mock: Gmail starts connected, and Connect /
 *    Extract run a short fake beat, with "Extract now" generating a few
 *    plausible items (see extractedActivitySlice). Demo-only; real mode never
 *    runs any of this.
 */

type ConnectionStatus = 'connected' | 'disconnected' | 'connecting';

interface Integration {
  id: string;
  name: string;
  /** What connecting this source actually does for the member. */
  description: string;
  icon: LucideIcon;
  /** Muted brand accent — desaturated so it reads warm against the plum theme,
   *  not a neon logo colour. Used as a low-alpha tile tint + icon colour. */
  accent: string;
  status: ConnectionStatus;
  /** ISO timestamp of the last successful sync (only while connected). */
  lastSyncedAt?: string;
  /** Transient — a manual "Extract now" pass is in flight. */
  extracting?: boolean;
  /** Which extraction generator this card's demo "Extract now" runs. */
  extractSource: ExtractSource;
}

/** Message shown in REAL mode for actions the (not-yet-wired) backend can't do. */
const NOT_WIRED_MSG = 'Not available yet — the integration backend isn’t wired up.';

/** Demo-only fake beats (ms) — the "Connecting…" / "Extracting…" pauses. */
const CONNECT_MS = 1400;
const EXTRACT_MS = 1200;

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

// Real-mode default: everything starts "not connected" (real flags are applied
// from GET /api/integrations/status). Demo mode overrides this on mount to show
// its showcase (Gmail pre-connected). Nothing here is seeded in real mode.
const INITIAL_INTEGRATIONS: Integration[] = [
  {
    id: 'gmail',
    name: 'Gmail',
    description: 'Surface follow-ups and action items from your inbox — no manual triage.',
    icon: Mail,
    accent: '#adadad',
    status: 'disconnected',
    extractSource: 'Gmail',
  },
  {
    id: 'jira',
    name: 'Jira',
    description: 'Pull your issues and sprint work into your day, without status updates.',
    icon: SquareKanban,
    accent: cssVar('--accent', '#ececec'),
    status: 'disconnected',
    extractSource: 'Jira',
  },
  {
    id: 'bitbucket',
    name: 'Bitbucket',
    description: 'Track your pull requests and commits as part of your current work.',
    icon: GitBranch,
    accent: '#8a8a8a',
    status: 'disconnected',
    extractSource: 'Bitbucket',
  },
];

export const Settings: React.FC = () => {
  const dispatch = useAppDispatch();
  const toast = useToast();
  const user = useAppSelector(selectCurrentUser);
  const isDemo = useAppSelector(selectIsDemo);
  const showCost = useShowCost();
  const isAdmin = useAppSelector(selectIsAdmin);
  const [branding, setBranding] = useState<ApiOrgBranding | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  useEffect(() => {
    void orgsApi.branding().then(setBranding).catch(() => setBranding(null));
  }, []);

  // Org timezone — the boundary every work-report day and digest week keys to.
  const [timezone, setTimezone] = useState('');
  const [tzBusy, setTzBusy] = useState(false);
  // The two org-wide sharing knobs. Null until the org loads, so the toggles
  // cannot flash a wrong state.
  const [sharing, setSharing] = useState<{ workDetail: boolean; transcriptSync: boolean } | null>(
    null,
  );
  const [sharingBusy, setSharingBusy] = useState(false);
  // Per-member preferences — ungated, every member reads their own. Null until loaded.
  const [prefs, setPrefs] = useState<{
    digestCadence: 'off' | 'daily' | 'weekly';
    stuckMatchOptOut: boolean;
  } | null>(null);
  const [prefsBusy, setPrefsBusy] = useState(false);
  useEffect(() => {
    void orgsApi
      .current()
      .then(({ org, membership }) => {
        if (isAdmin) {
          setTimezone(org.timezone);
          setSharing({
            workDetail: org.workDetail === true || org.transcriptSync === true,
            transcriptSync: org.transcriptSync === true,
          });
        }
        setPrefs({
          digestCadence: membership.digestCadence ?? 'weekly',
          stuckMatchOptOut: membership.stuckMatchOptOut ?? false,
        });
      })
      .catch(() => setTimezone(''));
  }, [isAdmin]);

  const patchSharing = (patch: { workDetail?: boolean; transcriptSync?: boolean }): void => {
    if (!sharing) return;
    const previous = sharing;
    // Mirror the server's pairing rule optimistically: transcripts imply work
    // detail, and dropping work detail drops transcripts with it.
    const next = { ...sharing, ...patch };
    if (patch.transcriptSync) next.workDetail = true;
    if (patch.workDetail === false) next.transcriptSync = false;
    setSharing(next);
    setSharingBusy(true);
    void orgsApi
      .update(patch)
      .then((org) =>
        setSharing({
          workDetail: org.workDetail === true || org.transcriptSync === true,
          transcriptSync: org.transcriptSync === true,
        }),
      )
      .catch(() => {
        setSharing(previous);
        toast.error('Could not save that');
      })
      .finally(() => setSharingBusy(false));
  };
  // Every zone this browser can spell; the server re-validates against IANA.
  const zones: string[] =
    (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ??
    [];

  const pickTimezone = (next: string): void => {
    const previous = timezone;
    setTimezone(next);
    setTzBusy(true);
    void orgsApi
      .update({ timezone: next })
      .then(() => toast.success(`Timezone set to ${next}`))
      .catch(() => {
        setTimezone(previous);
        toast.error('Could not save that timezone');
      })
      .finally(() => setTzBusy(false));
  };

  const pickCadence = (next: 'off' | 'daily' | 'weekly'): void => {
    if (!prefs) return;
    const previous = prefs;
    setPrefs({ ...prefs, digestCadence: next });
    setPrefsBusy(true);
    void orgsApi
      .preferences({ digestCadence: next })
      .catch(() => {
        setPrefs(previous);
        toast.error('Could not save that');
      })
      .finally(() => setPrefsBusy(false));
  };

  const toggleStuckMatch = (): void => {
    if (!prefs) return;
    const previous = prefs;
    const next = !prefs.stuckMatchOptOut;
    setPrefs({ ...prefs, stuckMatchOptOut: next });
    setPrefsBusy(true);
    void orgsApi
      .preferences({ stuckMatchOptOut: next })
      .catch(() => {
        setPrefs(previous);
        toast.error('Could not save that');
      })
      .finally(() => setPrefsBusy(false));
  };

  /** Downscaled to a 128px square before it is stored — this renders at 18px. */
  const pickLogo = (file: File): void => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = 128;
        c.height = 128;
        const ctx = c.getContext('2d');
        if (!ctx) return;
        const side = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 128, 128);
        setLogoBusy(true);
        void orgsApi
          .setBranding(c.toDataURL('image/png'))
          .then((b) => { setBranding(b); toast.success('Logo updated'); })
          .catch(() => toast.error('Could not save that logo'))
          .finally(() => setLogoBusy(false));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };
  const email = user?.email ?? 'you@example.com';
  const [integrations, setIntegrations] = useState<Integration[]>(INITIAL_INTEGRATIONS);

  const patch = (id: string, next: Partial<Integration>) =>
    setIntegrations((prev) => prev.map((i) => (i.id === id ? { ...i, ...next } : i)));

  // DEMO: showcase state — Gmail starts connected. REAL: reflect the user's
  // actual gmail/jira flags from GET /api/integrations/status (bitbucket has no
  // server flag yet). Any error just leaves things not connected — never faked.
  useEffect(() => {
    if (isDemo) {
      setIntegrations((prev) =>
        prev.map((i) =>
          i.id === 'gmail' ? { ...i, status: 'connected', lastSyncedAt: hoursAgo(2) } : i,
        ),
      );
      return;
    }
    if (!user) return;
    let cancelled = false;
    integrationsApi
      .status()
      .then((rows) => {
        if (cancelled) return;
        const mine = rows.find((r) => r.userId === user.id);
        if (!mine) return;
        setIntegrations((prev) =>
          prev.map((i) => {
            const connected =
              (i.id === 'gmail' && mine.gmail) || (i.id === 'jira' && mine.jira);
            return connected ? { ...i, status: 'connected' } : i;
          }),
        );
      })
      .catch(() => {
        /* status unavailable — leave all sources not connected (no faking) */
      });
    return () => {
      cancelled = true;
    };
  }, [isDemo, user]);

  // REAL mode: nothing below is wired to the backend yet, so say so plainly.
  const notWired = () => toast.info(NOT_WIRED_MSG);

  // DEMO mode: fake OAuth handshake, then flip to connected (guarded so a
  // mid-flight disconnect wins).
  const connect = (id: string) => {
    if (!isDemo) return notWired();
    patch(id, { status: 'connecting' });
    setTimeout(() => {
      setIntegrations((prev) =>
        prev.map((i) =>
          i.id === id && i.status === 'connecting'
            ? { ...i, status: 'connected', lastSyncedAt: new Date().toISOString() }
            : i,
        ),
      );
    }, CONNECT_MS);
  };

  const disconnect = (id: string) => {
    if (!isDemo) return notWired();
    patch(id, { status: 'disconnected', lastSyncedAt: undefined, extracting: false });
  };

  // DEMO mode: fake extract beat, then generate a few items into the store and
  // refresh "last synced". REAL mode: not available yet.
  const extract = (id: string) => {
    if (!isDemo) return notWired();
    const integration = integrations.find((i) => i.id === id);
    if (!integration || !user) return;
    patch(id, { extracting: true });
    setTimeout(() => {
      setIntegrations((prev) =>
        prev.map((i) =>
          i.id === id && i.extracting
            ? { ...i, extracting: false, lastSyncedAt: new Date().toISOString() }
            : i,
        ),
      );
      dispatch(extractFromSource({ userId: user.id, source: integration.extractSource }));
      toast.success(`${integration.name} extracted — check your Inbox and My day.`);
    }, EXTRACT_MS);
  };

  const connectedCount = integrations.filter((i) => i.status === 'connected').length;

  return (
    <div className="flex flex-col gap-6">
      {isAdmin && (
        <section className="glass flex flex-col gap-3 rounded-2xl p-5">
          <div className="flex flex-col gap-1">
            <p className="n-p2 text-text-secondary">Organization logo</p>
            <p className="n-p3 text-text-muted">
              Shown in the top bar beside your organization's name. Square works best.
            </p>
          </div>
          <div className="flex items-center gap-3">
            {branding?.logoDataUrl ? (
              <img src={branding.logoDataUrl} alt="" className="h-10 w-10 rounded-lg" />
            ) : (
              <div className="grid h-10 w-10 place-items-center rounded-lg border border-dashed border-white/15 text-xs text-text-muted">
                —
              </div>
            )}
            <label className="cursor-pointer rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-sm text-text-primary hover:bg-white/10">
              {logoBusy ? 'Saving…' : branding?.logoDataUrl ? 'Replace' : 'Upload'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) pickLogo(f);
                }}
              />
            </label>
            {branding?.logoDataUrl && (
              <button
                type="button"
                disabled={logoBusy}
                onClick={() => {
                  setLogoBusy(true);
                  void orgsApi
                    .setBranding(null)
                    .then(setBranding)
                    .finally(() => setLogoBusy(false));
                }}
                className="text-sm text-text-muted hover:text-error"
              >
                Remove
              </button>
            )}
          </div>
        </section>
      )}

      {isAdmin && (
        <section className="glass flex flex-col gap-3 rounded-2xl p-5">
          <div className="flex flex-col gap-1">
            <p className="n-p2 text-text-secondary">Organization timezone</p>
            <p className="n-p3 text-text-muted">
              Where this organization's day begins. Work reports and the weekly digest key their
              "Today" and "This Week" to it — for everyone, wherever they read from.
            </p>
          </div>
          <div className="flex items-center gap-3">
            {zones.length > 0 ? (
              <select
                value={timezone}
                disabled={tzBusy || !timezone}
                onChange={(e) => pickTimezone(e.target.value)}
                className="h-11 max-w-xs flex-1 rounded-xl border border-white/10 bg-white/5 px-3 text-sm text-text-primary outline-none focus:border-white/25 [&>option]:bg-[#1c1424]"
              >
                {/* The stored zone stays listed even if this browser can't spell it. */}
                {!zones.includes(timezone) && timezone && (
                  <option value={timezone}>{timezone}</option>
                )}
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={timezone}
                disabled={tzBusy}
                placeholder="Asia/Kolkata"
                onChange={(e) => setTimezone(e.target.value)}
                onBlur={(e) => e.target.value.trim() && pickTimezone(e.target.value.trim())}
                className="h-11 max-w-xs flex-1 rounded-xl border border-white/10 bg-white/5 px-3 text-sm text-text-primary outline-none focus:border-white/25"
              />
            )}
            {tzBusy && <Loader2 size={15} className="animate-spin text-text-muted" />}
          </div>
        </section>
      )}

      {isAdmin && sharing && (
        <section className="glass flex flex-col gap-4 rounded-2xl p-5">
          <div className="flex flex-col gap-1">
            <p className="n-p2 text-text-secondary">Work sharing</p>
            <p className="n-p3 text-text-muted">
              What members' desktops may sync beyond titles, summaries and totals. Both apply
              org-wide, reach back only to your history start date, and every member keeps a
              per-device off switch and the per-session private toggle.
            </p>
          </div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-0.5">
              <p className="text-sm text-text-primary">Work detail</p>
              <p className="n-p3 max-w-lg text-text-muted">
                Repo-relative file paths per session — what powers "you two are in the same
                files" and the digest's collision evidence.
              </p>
            </div>
            <button
              type="button"
              disabled={sharingBusy}
              onClick={() => patchSharing({ workDetail: !sharing.workDetail })}
              className={
                'shrink-0 rounded-xl border px-3.5 py-2 text-sm transition ' +
                (sharing.workDetail
                  ? 'border-white/20 bg-white/15 text-text-primary'
                  : 'border-white/10 bg-white/5 text-text-muted hover:bg-white/10')
              }
            >
              {sharing.workDetail ? 'On' : 'Off'}
            </button>
          </div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-0.5">
              <p className="text-sm text-text-primary">Transcript sync</p>
              <p className="n-p3 max-w-lg text-text-muted">
                Conversations — code included, secrets stripped — stored encrypted in your org
                and readable by teammates and project co-members. Turning this on turns work
                detail on with it.
              </p>
            </div>
            <button
              type="button"
              disabled={sharingBusy}
              onClick={() => patchSharing({ transcriptSync: !sharing.transcriptSync })}
              className={
                'shrink-0 rounded-xl border px-3.5 py-2 text-sm transition ' +
                (sharing.transcriptSync
                  ? 'border-white/20 bg-white/15 text-text-primary'
                  : 'border-white/10 bg-white/5 text-text-muted hover:bg-white/10')
              }
            >
              {sharing.transcriptSync ? 'On' : 'Off'}
            </button>
          </div>
        </section>
      )}

      {/* Page header */}
      <div className="flex flex-col gap-1">
        <p className="eyebrow">Settings</p>
        <h1 className="h-title text-text-primary">Connect your tools.</h1>
        <p className="n-p2 mt-1 text-text-secondary">
          Link a source and your day fills itself in — pulled from your work, never a form.{' '}
          <span className="text-text-muted">
            {connectedCount} of {integrations.length} connected.
          </span>
        </p>
      </div>

      {/* Section: Integrations — further sections go below as siblings. */}
      <h2 className="n-h4 text-text-primary">Integrations</h2>

      {/* Integration cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {integrations.map((integration) => (
          <IntegrationCard
            key={integration.id}
            integration={integration}
            email={email}
            onConnect={() => connect(integration.id)}
            onDisconnect={() => disconnect(integration.id)}
            onExtract={() => extract(integration.id)}
          />
        ))}
      </div>

      {/* Section: Display — how numbers read across the product. */}
      <h2 className="n-h4 text-text-primary">Display</h2>

      <div className="rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={showCost}
            onChange={(e) => setShowCost(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-primary)]"
          />
          <span className="flex flex-col gap-1">
            <span className="n-p3-medium text-text-primary">Show cost</span>
            <span className="text-sm text-text-secondary">
              Effort is measured in tokens. Dollar figures are optional and off by default —
              turn this on to see cost alongside the work it bought.
            </span>
            <span className="text-xs text-text-muted">
              Your view, on this browser. Nothing changes for anyone else.
            </span>
          </span>
        </label>
      </div>

      {/* Section: Preferences — per-member, applies wherever you read. */}
      <h2 className="n-h4 text-text-primary">Preferences</h2>

      {prefs && (
        <div className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-0.5">
              <p className="text-sm text-text-primary">Digest email</p>
              <p className="n-p3 max-w-lg text-text-muted">
                How often your team digest lands in your inbox.
              </p>
            </div>
            <select
              value={prefs.digestCadence}
              disabled={prefsBusy}
              onChange={(e) => pickCadence(e.target.value as 'off' | 'daily' | 'weekly')}
              className="h-11 max-w-xs rounded-xl border border-white/10 bg-white/5 px-3 text-sm text-text-primary outline-none focus:border-white/25 [&>option]:bg-[#1c1424]"
            >
              <option value="weekly">Weekly</option>
              <option value="daily">Daily</option>
              <option value="off">Off</option>
            </select>
          </div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-0.5">
              <p className="text-sm text-text-primary">Suggest teammates who can unblock me</p>
              <p className="n-p3 max-w-lg text-text-muted">
                On by default. Opt out and you're never DM'd a match, and your shipped work is
                never surfaced to someone else as the answer to their blocker.
              </p>
            </div>
            <button
              type="button"
              disabled={prefsBusy}
              onClick={toggleStuckMatch}
              className={
                'shrink-0 rounded-xl border px-3.5 py-2 text-sm transition ' +
                (!prefs.stuckMatchOptOut
                  ? 'border-white/20 bg-white/15 text-text-primary'
                  : 'border-white/10 bg-white/5 text-text-muted hover:bg-white/10')
              }
            >
              {!prefs.stuckMatchOptOut ? 'On' : 'Off'}
            </button>
          </div>
        </div>
      )}

      {/* Framing note — consistent with the rest of the product */}
      <p className="text-xs text-text-muted">
        Scaffolding for your work — connected sources feed process and team health, never
        individual productivity scores.
      </p>
    </div>
  );
};

interface IntegrationCardProps {
  integration: Integration;
  email: string;
  onConnect: () => void;
  onDisconnect: () => void;
  onExtract: () => void;
}

const IntegrationCard: React.FC<IntegrationCardProps> = ({
  integration,
  email,
  onConnect,
  onDisconnect,
  onExtract,
}) => {
  const { name, description, icon: Icon, accent, status, lastSyncedAt, extracting } = integration;
  const isConnected = status === 'connected';
  const isConnecting = status === 'connecting';
  const isExtracting = Boolean(extracting);

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
      <div className="flex items-start justify-between">
        {/* Brand tile */}
        <div
          className="grid h-12 w-12 place-items-center rounded-2xl border"
          style={{ backgroundColor: withAlpha(accent, 0.08), borderColor: withAlpha(accent, 0.17), color: accent }}
        >
          <Icon size={22} strokeWidth={2} />
        </div>

        {/* Status badge */}
        {isConnected ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-success-border bg-success-bg px-2.5 py-1 text-xs font-medium text-success">
            <Check size={12} strokeWidth={2.5} />
            Connected
          </span>
        ) : isConnecting ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-primary-border bg-primary-bg px-2.5 py-1 text-xs font-medium text-primary-light">
            <Loader2 size={12} className="animate-spin" />
            Connecting…
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-xs font-medium text-text-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-text-muted" aria-hidden />
            Not connected
          </span>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <h2 className="n-h4 text-text-primary">{name}</h2>
        <p className="text-sm text-text-secondary">{description}</p>
      </div>

      {/* Connected detail — who + last sync */}
      {isConnected && (
        <div className="rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-2">
          <p className="text-xs font-medium text-text-secondary">
            Connected as <span className="text-text-primary">{email}</span>
          </p>
          {lastSyncedAt && (
            <p className="mt-0.5 text-xs text-text-muted">Last synced {timeAgo(lastSyncedAt)}</p>
          )}
        </div>
      )}

      {isConnected ? (
        // Connected: pull work in now (Extract) or drop the source (Disconnect).
        <div className="mt-auto flex gap-2">
          <button
            type="button"
            onClick={onExtract}
            disabled={isExtracting}
            className="inline-flex h-11 flex-1 items-center justify-center whitespace-nowrap rounded-xl bg-primary px-4 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {isExtracting ? (
              <>
                <Loader2 size={15} className="mr-2 animate-spin" />
                Extracting…
              </>
            ) : (
              <>
                <DownloadCloud size={15} className="mr-2" />
                Extract now
              </>
            )}
          </button>
          <button
            type="button"
            onClick={onDisconnect}
            disabled={isExtracting}
            className="inline-flex h-11 items-center justify-center whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-70"
          >
            <RefreshCw size={15} className="mr-2" />
            Disconnect
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={onConnect}
          disabled={isConnecting}
          className="mt-auto inline-flex h-11 w-full items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-70"
        >
          {isConnecting ? (
            <>
              <Loader2 size={15} className="mr-2 animate-spin" />
              Connecting…
            </>
          ) : (
            <>
              <Plus size={15} className="mr-2" />
              Connect {name}
            </>
          )}
        </button>
      )}
    </div>
  );
};

export default Settings;
