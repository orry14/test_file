import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, Laptop, Loader2, Mail, RefreshCw, X } from 'lucide-react';
import {
  ApiError,
  ropeteamApi,
  usersApi,
  type ApiRopeDevice,
  type ApiUser,
} from '@services/api';
import { useToast } from '@components/Feedback/ToastProvider';

/**
 * Admin page for connecting a team member who never logs into this site —
 * they only ever touch the Ropeteam desktop app. An admin mints a one-time
 * enrollment token here on the member's behalf; the backend emails it to
 * them automatically (falling back to a copyable token if delivery fails).
 * The member pastes it into the Ropeteam app, which binds its own device
 * key and never needs a website session again. See ropeteamApi.issueEnrollToken's
 * doc comment for the full flow.
 *
 * Deliberately one-at-a-time, no bulk/"select all" action: emailing a live
 * credential to every member in one click is exactly the kind of mistake a
 * bulk selector invites — an admin should look at each row before sending.
 */

const initials = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length >= 2 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
};

/** Lightweight themed modal — dimmed backdrop + token surface card, same pattern used elsewhere. */
const Modal: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({
  title,
  onClose,
  children,
}) => (
  <div
    className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
    onClick={onClose}
    role="presentation"
  >
    <div
      className="flex w-full max-w-md flex-col rounded-2xl border border-white/10 bg-card-elevated p-6 shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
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
          <X size={18} />
        </button>
      </div>
      {children}
    </div>
  </div>
);

export const DeviceEnrollment: React.FC = () => {
  const toast = useToast();
  const [users, setUsers] = useState<ApiUser[]>([]);
  const [devices, setDevices] = useState<ApiRopeDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [mintingId, setMintingId] = useState<string | null>(null);
  const [tokenResult, setTokenResult] = useState<{
    user: ApiUser;
    token: string;
    expiresAt: string;
    emailedTo?: string;
    emailError?: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const [revokeTarget, setRevokeTarget] = useState<{ user: ApiUser; device: ApiRopeDevice } | null>(
    null,
  );
  const [revoking, setRevoking] = useState(false);

  // Re-enrolling the desktop app on the same machine mints a brand new device
  // row instead of reusing the old one, so a handful of members have a dozen+
  // rows piled up. Newest first, capped like the analytics feeds elsewhere —
  // all of it is still reachable (and revokable) via "Show more", nothing's
  // hidden, just collapsed.
  const DEVICE_LIMIT = 3;
  const [expandedUsers, setExpandedUsers] = useState<Set<string>>(new Set());
  const toggleExpanded = (userId: string) =>
    setExpandedUsers((prev) => {
      const next = new Set(prev);
      next.has(userId) ? next.delete(userId) : next.add(userId);
      return next;
    });

  const load = () => {
    setLoading(true);
    Promise.all([usersApi.listAll(), ropeteamApi.listDevices()])
      .then(([u, d]) => {
        setUsers(u.filter((x) => x.status !== 'deactivated'));
        setDevices(d);
        setError(null);
      })
      .catch((e) =>
        setError(e instanceof ApiError ? e.message : 'Could not load device enrollment data'),
      )
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const devicesByUser = useMemo(() => {
    const map = new Map<string, ApiRopeDevice[]>();
    for (const d of devices) {
      const arr = map.get(d.memberId) ?? [];
      arr.push(d);
      map.set(d.memberId, arr);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => (a.enrolledAt < b.enrolledAt ? 1 : -1));
    }
    return map;
  }, [devices]);

  const mint = async (user: ApiUser) => {
    setMintingId(user.id);
    try {
      const { token, expiresAt, emailedTo, emailError } = await ropeteamApi.issueEnrollToken(user.id);
      setCopied(false);
      setTokenResult({ user, token, expiresAt, emailedTo, emailError });
    } catch (e) {
      toast.error(
        e instanceof ApiError
          ? e.message
          : `Could not generate a token for ${user.name ?? user.email}`,
      );
    } finally {
      setMintingId(null);
    }
  };

  const copyToken = async () => {
    if (!tokenResult) return;
    try {
      await navigator.clipboard.writeText(tokenResult.token);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy — select and copy the token manually.');
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await ropeteamApi.revokeDevice(revokeTarget.user.id, revokeTarget.device.deviceId);
      toast.success(`Revoked ${revokeTarget.user.name ?? revokeTarget.user.email}'s device`);
      setRevokeTarget(null);
      load();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not revoke device');
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="eyebrow">Ropeteam · admin</p>
          <h1 className="h-title text-text-primary">Device enrollment.</h1>
          <p className="n-p2 mt-1 text-text-secondary">
            Connect a member who only uses the Ropeteam desktop app — mint a one-time token, and
            it's emailed to them automatically. They paste it in once, and never need this site
            again.
          </p>
        </div>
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

      <div className="overflow-x-auto rounded-2xl border border-white/10 bg-white/[0.04]">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-white/10 bg-white/[0.04]">
              <th className="px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-text-muted">
                Member
              </th>
              <th className="px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-text-muted">
                Status
              </th>
              <th className="px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-text-muted">
                Devices
              </th>
              <th className="px-4 py-2.5 text-right text-xs font-semibold uppercase tracking-wide text-text-muted">
                Action
              </th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const userDevices = devicesByUser.get(u.id) ?? [];
              const active = userDevices.filter((d) => d.status === 'active');
              const label = u.name ?? u.email;
              return (
                <tr
                  key={u.id}
                  className="border-b border-white/[0.05] transition-colors last:border-0 hover:bg-white/[0.03]"
                >
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-xs font-medium text-text-primary">
                        {initials(label)}
                      </span>
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-sm font-medium text-text-primary">{label}</span>
                        <span className="truncate text-xs text-text-muted">{u.email}</span>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {active.length > 0 ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-success-border bg-success-bg px-2.5 py-1 text-xs font-medium text-success">
                        <span className="h-1.5 w-1.5 rounded-full bg-success" />
                        Connected
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-2.5 py-1 text-xs font-medium text-text-muted">
                        <span className="h-1.5 w-1.5 rounded-full bg-white/20" />
                        Not connected
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {userDevices.length === 0 ? (
                      <span className="text-xs text-text-dim">—</span>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {(expandedUsers.has(u.id)
                          ? userDevices
                          : userDevices.slice(0, DEVICE_LIMIT)
                        ).map((d) => (
                          <div key={d.id} className="flex items-center gap-2">
                            <Laptop size={13} className="shrink-0 text-text-muted" />
                            <span className="truncate text-xs text-text-secondary">
                              {d.displayName ?? d.deviceInfo?.hostname ?? `device ${d.deviceId.slice(0, 8)}`}
                            </span>
                            {d.status === 'revoked' ? (
                              <span className="text-xs text-text-dim">revoked</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setRevokeTarget({ user: u, device: d })}
                                className="text-xs font-medium text-error transition-colors hover:underline"
                              >
                                Revoke
                              </button>
                            )}
                          </div>
                        ))}
                        {userDevices.length > DEVICE_LIMIT && (
                          <button
                            type="button"
                            onClick={() => toggleExpanded(u.id)}
                            className="self-start text-xs font-medium text-text-muted transition-colors hover:text-text-primary"
                          >
                            {expandedUsers.has(u.id)
                              ? 'Show less'
                              : `Show ${userDevices.length - DEVICE_LIMIT} more`}
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => mint(u)}
                      disabled={mintingId === u.id}
                      className="inline-flex h-7 items-center rounded-lg border border-white/10 bg-white/5 px-2 text-xs font-medium text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {mintingId === u.id ? (
                        <Loader2 size={12} className="mr-1 animate-spin" />
                      ) : (
                        <Mail size={12} className="mr-1" />
                      )}
                      Generate &amp; email token
                    </button>
                  </td>
                </tr>
              );
            })}
            {!loading && users.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-sm text-text-muted">
                  No members to enroll.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Enrollment token result */}
      {tokenResult && (
        <Modal title="Enrollment token" onClose={() => setTokenResult(null)}>
          <div className="flex flex-col gap-4">
            {tokenResult.emailedTo ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-success-border bg-success-bg px-3 py-2.5">
                <Mail size={15} className="mt-0.5 shrink-0 text-success" />
                <p className="text-sm text-text-secondary">
                  Emailed to{' '}
                  <span className="font-medium text-text-primary">{tokenResult.emailedTo}</span> —
                  it's also below to copy as a backup (Slack, in person, whatever's faster).
                </p>
              </div>
            ) : (
              <div className="flex items-start gap-2.5 rounded-xl border border-error-border bg-error-bg px-3 py-2.5">
                <AlertTriangle size={15} className="mt-0.5 shrink-0 text-error" />
                <p className="text-sm text-text-secondary">
                  Couldn't email this automatically
                  {tokenResult.emailError ? ` (${tokenResult.emailError})` : ''} — copy it below and
                  send it to{' '}
                  <span className="font-medium text-text-primary">
                    {tokenResult.user.name ?? tokenResult.user.email}
                  </span>{' '}
                  yourself.
                </p>
              </div>
            )}
            <p className="text-sm text-text-secondary">
              One-time use for their Ropeteam desktop app's enrollment screen — expires{' '}
              {new Date(tokenResult.expiresAt).toLocaleString()}.
            </p>
            <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2.5">
              <code className="flex-1 truncate text-sm text-text-primary">{tokenResult.token}</code>
              <button
                type="button"
                onClick={copyToken}
                aria-label="Copy token"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-text-primary"
              >
                {copied ? <Check size={16} className="text-success" /> : <Copy size={16} />}
              </button>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setTokenResult(null)}
                className="inline-flex h-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10"
              >
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Revoke confirmation */}
      {revokeTarget && (
        <Modal title="Revoke device" onClose={() => setRevokeTarget(null)}>
          <div className="flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-error-border bg-error-bg text-error">
                <AlertTriangle size={18} />
              </span>
              <p className="text-sm text-text-secondary">
                Revoke{' '}
                <span className="font-medium text-text-primary">
                  {revokeTarget.device.displayName ?? 'this device'}
                </span>{' '}
                for{' '}
                <span className="font-medium text-text-primary">
                  {revokeTarget.user.name ?? revokeTarget.user.email}
                </span>
                ? It'll stop syncing immediately — e.g. a lost or replaced laptop. They'll need a
                fresh enrollment token to reconnect.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRevokeTarget(null)}
                className="inline-flex h-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-60"
                disabled={revoking}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmRevoke}
                disabled={revoking}
                className="inline-flex h-10 items-center justify-center rounded-xl bg-error px-4 text-sm font-semibold text-white transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {revoking && <Loader2 size={15} className="mr-2 animate-spin" />}
                {revoking ? 'Revoking…' : 'Revoke device'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

export default DeviceEnrollment;
