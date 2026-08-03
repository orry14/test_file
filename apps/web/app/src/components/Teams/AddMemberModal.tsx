import React, { useState } from 'react';
import { AlertTriangle, Check, Loader2, SkipForward, UserPlus, X } from 'lucide-react';
import {
  ApiError,
  invitesApi,
  usersApi,
  type ApiCreateInvitesResult,
  type ApiOrgRole,
  type ApiTeam,
} from '@services/api';

const BTN_PRIMARY =
  'inline-flex h-11 items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-70';
const BTN_SECONDARY =
  'inline-flex h-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-70';
const FIELD =
  'w-full rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 text-sm text-text-primary outline-none transition-colors placeholder:text-text-dim focus:border-primary-border';

interface AddMemberModalProps {
  onClose: () => void;
  /** Refresh the roster — new people appear as `invited` until they sign in. */
  onAdded: () => void;
  /** Teams the invitee can be dropped straight into. Empty hides the picker. */
  teams?: ApiTeam[];
}

/** Commas, semicolons, whitespace and newlines all separate — people paste from anywhere. */
const parseEmails = (raw: string): string[] => [
  ...new Set(
    raw
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  ),
];

/**
 * Add one or more teammates.
 *
 * Two genuinely different jobs behind one button, because the distinction is
 * invisible from the outside and getting it wrong is silent:
 *
 *  - **Emailed** (default) — `POST /orgs/current/invites`. Each address gets a
 *    single-use link, seat limits are enforced, and role/team ride along.
 *  - **Roster only** — `POST /users/invite`. Creates the row so they can be
 *    assigned work now, and sends nothing. For people you'll tell in person.
 *    The checkbox says so, because "invited" with no email arriving is the
 *    kind of thing an admin discovers a week later.
 */
export const AddMemberModal: React.FC<AddMemberModalProps> = ({ onClose, onAdded, teams = [] }) => {
  const [raw, setRaw] = useState('');
  const [role, setRole] = useState<ApiOrgRole>('member');
  const [teamId, setTeamId] = useState('');
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ApiCreateInvitesResult | null>(null);

  const emails = parseEmails(raw);

  const submit = async (): Promise<void> => {
    if (!emails.length || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (notify) {
        setResult(
          await invitesApi.create(emails, { role, ...(teamId ? { teamId } : {}) }),
        );
      } else {
        // No batch endpoint on the roster-only path — invite each and shape the
        // outcome like the emailed one so the summary below reads the same.
        const invited: ApiCreateInvitesResult['invited'] = [];
        const skipped: ApiCreateInvitesResult['skipped'] = [];
        for (const email of emails) {
          try {
            const u = await usersApi.invite(email);
            invited.push({ id: u.id, email: u.email, role: 'member', expiresAt: '' });
          } catch (e) {
            skipped.push({
              email,
              reason: e instanceof ApiError ? e.message : 'Could not add',
            });
          }
        }
        setResult({ invited, skipped, failed: [] });
      }
      onAdded();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not add anyone right now.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="flex max-h-[88vh] w-full max-w-md flex-col overflow-y-auto rounded-2xl border border-white/10 bg-card-elevated p-6 shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Add members"
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="n-h4 text-text-primary">Add members</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-8 w-8 place-items-center rounded-full border border-white/10 bg-white/5 text-text-secondary transition-colors hover:text-text-primary"
          >
            <X size={15} />
          </button>
        </div>

        {!result && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="add-emails" className="n-label-medium text-text-secondary">
                Work email
              </label>
              <textarea
                id="add-emails"
                rows={3}
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
                placeholder="maya@acme.com, sam@acme.com"
                className={`${FIELD} resize-y`}
              />
              <p className="n-label-regular text-text-muted">
                {emails.length > 1
                  ? `${emails.length} addresses — separate with commas, spaces or new lines.`
                  : 'One or several — separate with commas, spaces or new lines.'}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="add-role" className="n-label-medium text-text-secondary">
                  Role
                </label>
                <select
                  id="add-role"
                  value={role}
                  onChange={(e) => setRole(e.target.value as ApiOrgRole)}
                  disabled={!notify}
                  className={`${FIELD} disabled:opacity-50`}
                >
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              {teams.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="add-team" className="n-label-medium text-text-secondary">
                    Team <span className="text-text-dim">(optional)</span>
                  </label>
                  <select
                    id="add-team"
                    value={teamId}
                    onChange={(e) => setTeamId(e.target.value)}
                    disabled={!notify}
                    className={`${FIELD} disabled:opacity-50`}
                  >
                    <option value="">No team</option>
                    {teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3">
              <input
                type="checkbox"
                checked={notify}
                onChange={(e) => setNotify(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-primary)]"
              />
              <span className="n-label-regular text-text-secondary">
                <span className="n-p3-medium text-text-primary">Email them an invite link</span>
                <br />
                {notify
                  ? 'Each address gets a single-use link to join.'
                  : 'Nothing is sent — they’re added to the roster so you can assign work now, and appear once they sign in themselves.'}
              </span>
            </label>

            {error && (
              <p className="rounded-xl border border-error-border bg-error-bg px-3.5 py-2.5 n-label-regular text-error">
                {error}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button
                type="button"
                className={BTN_PRIMARY}
                onClick={submit}
                disabled={busy || !emails.length}
              >
                {busy ? (
                  <>
                    <Loader2 size={15} className="mr-2 animate-spin" /> Adding…
                  </>
                ) : (
                  <>
                    <UserPlus size={15} className="mr-2" />
                    {notify ? 'Send invites' : 'Add to roster'}
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {result && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              {result.invited.map((r) => (
                <p key={r.email} className="flex items-center gap-2 n-p3 text-text-secondary">
                  <Check size={14} className="shrink-0 text-success" />
                  {r.email}
                  <span className="ml-auto n-label-regular text-text-muted">
                    {notify ? 'invited' : 'added'}
                  </span>
                </p>
              ))}
              {result.skipped.map((r) => (
                <p key={r.email} className="flex items-start gap-2 n-p3 text-text-secondary">
                  <SkipForward size={14} className="mt-0.5 shrink-0 text-text-muted" />
                  <span className="min-w-0">
                    {r.email}
                    <span className="block n-label-regular text-text-muted">{r.reason}</span>
                  </span>
                </p>
              ))}
              {/* Not invited: the API revokes the invitation when the email
                  fails, so these people have nothing — they need a retry. */}
              {result.failed.map((r) => (
                <p key={r.email} className="flex items-start gap-2 n-p3 text-text-secondary">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0 text-error" />
                  <span className="min-w-0">
                    {r.email}
                    <span className="block n-label-regular text-error">
                      Not invited — {r.reason}
                    </span>
                  </span>
                </p>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className={BTN_SECONDARY}
                onClick={() => {
                  setResult(null);
                  setRaw('');
                }}
              >
                Add more
              </button>
              <button type="button" className={BTN_PRIMARY} onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default AddMemberModal;
