import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { PersonAvatar } from '../overview/avatar.js';
import { RoleSelect, mix } from '../teams-page/bits.js';
import { AlertTriangleIcon, SearchIcon, TrashIcon, XIcon } from '../teams-page/icons.js';
import { ReportingLinesPanel, UnassignedPanel } from './lines.js';
import { CrownIcon, EyeIcon, EyeOffIcon, ShieldCheckIcon, UserRoundIcon } from './icons.js';
import type {
  RolesDataSource,
  RolesOrgNode,
  RolesPageMember,
  RolesTeamRole,
  RolesTeamScope,
} from './types.js';

/**
 * Roles — ONE list of people, for the team selected in the top bar (when the
 * app has one). On the team → the row shows their per-team role. Not on the
 * team → the row just shows who they are. Same list, same person, one place.
 *
 * TEAM STAFFING IS NOT DONE HERE — people are put on teams from the Teams
 * page. This page sets ONLY the platform role (admin ⇄ member), peer
 * visibility, roster removal and reporting lines.
 */

/** Membership filter — the thing the two old lists used to express structurally. */
type ScopeFilter = 'all' | 'team';

// A role distinction, not an integration one — it doesn't borrow source colors.
const ROLE_META: Record<RolesTeamRole, { label: string; icon: React.FC<{ size?: number }>; color: string }> = {
  manager: { label: 'Manager', icon: CrownIcon, color: 'var(--color-tag-purple, #c9c9c9)' },
  member: { label: 'Member', icon: UserRoundIcon, color: 'var(--color-text-secondary, #a0a0a0)' },
};

interface Row {
  person: RolesPageMember;
  /** Their per-team role, or undefined when they're not on the selected team. */
  teamRole?: RolesTeamRole;
}

/**
 * Sort rank — most authority first: platform admins, then the team's managers,
 * then its members, then everyone else in the org. An admin left wherever
 * their name falls is the row you're least careful around.
 */
const rankOf = (row: Row): number => {
  if (row.person.admin) return 0;
  if (row.teamRole === 'manager') return 1;
  if (row.teamRole === 'member') return 2;
  return 3; // not on this team
};

const TRIGGER =
  'rounded-xl border border-white/10 bg-white/5 py-2.5 pl-4 pr-9 n-p3-medium text-text-primary transition-all hover:bg-white/[0.08] focus:border-primary-border focus:outline-none';

/** Destructive-action confirmation — the bin click arms, this dialog commits.
 *  Portaled to <body> wearing rt-roles-layer so it escapes any backdrop-filter
 *  ancestor and still sits inside the desktop's preflight scope. */
const ConfirmRemove: React.FC<{
  person: RolesPageMember;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}> = ({ person, busy, error, onConfirm, onClose }) => {
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  return createPortal(
    <div
      className="rt-roles-layer fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={() => !busy && onClose()}
      role="presentation"
    >
      <div
        className="flex w-full max-w-md flex-col rounded-2xl border border-white/10 bg-card-elevated p-6 shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`Remove ${person.name}?`}
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="n-h4 text-text-primary">Remove {person.name}?</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="grid h-8 w-8 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-text-primary disabled:opacity-50"
          >
            <XIcon size={18} />
          </button>
        </div>
        <div className="flex flex-col gap-4">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-error-border bg-error-bg text-error">
              <AlertTriangleIcon size={18} />
            </span>
            <p className="n-p3 text-text-secondary">
              They&apos;ll disappear from every page and every team immediately and won&apos;t be
              able to sign in. Their data stays exactly as it is — nothing is deleted. If they sign
              in again, they&apos;re back on the roster automatically; their teams are re-assigned
              by an admin.
            </p>
          </div>
          {error && <p className="text-sm text-error">{error}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="inline-flex h-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy}
              className="inline-flex h-11 items-center justify-center rounded-xl bg-error px-4 text-sm font-semibold text-white transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <TrashIcon size={15} className="mr-2" />
              {busy ? 'Removing…' : 'Remove'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export interface RolesPageProps {
  roster: RolesPageMember[];
  source: RolesDataSource;
  /** The viewer — their own row loses its controls. */
  viewerId?: string;
  /** Platform admin — role dropdowns, hide toggles, removal. */
  viewerIsAdmin?: boolean;
  /** The selected team: an object when one is picked, null when the app has a
   *  team switcher but nothing selected, undefined when it has no switcher. */
  team?: RolesTeamScope | null;
  /** The org tree for the reporting-line panels; omit to hide them. */
  orgNodes?: RolesOrgNode[];
  /** People with no manager set — the unassigned panel's rows. */
  unassigned?: RolesOrgNode[];
  /** Reporting-line edit permission — defaults to viewerIsAdmin. */
  canEditLines?: boolean;
  /** In-page header (eyebrow/title track the filter); the desktop's window
   *  chrome carries its own, so it turns this off. */
  showHeader?: boolean;
  /** Admin buttons beside the header — Add/Import live app-side. */
  headerActions?: React.ReactNode;
  error?: string | null;
  onDismissError?: () => void;
  loading?: boolean;
  loadingSlot?: React.ReactNode;
  /** Row click-through to the person's page, when the app has one. */
  onOpenMember?: (memberId: string) => void;
}

export const RolesPage: React.FC<RolesPageProps> = ({
  roster,
  source,
  viewerId,
  viewerIsAdmin = false,
  team,
  orgNodes,
  unassigned,
  canEditLines = viewerIsAdmin,
  showHeader = true,
  headerActions,
  error,
  onDismissError,
  loading = false,
  loadingSlot,
  onOpenMember,
}) => {
  const hasTeamScope = team !== undefined;
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<ScopeFilter>('all');

  const [roleBusy, setRoleBusy] = useState<string | null>(null);
  const [hideBusy, setHideBusy] = useState<string | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);

  // Platform role (admin ⇄ member) — DB-authoritative. Only admins see the
  // dropdown; the API additionally forbids changing your own.
  const changePlatformRole = async (person: RolesPageMember, next: 'admin' | 'member') => {
    if (roleBusy || !!person.admin === (next === 'admin')) return;
    setRoleBusy(person.id);
    setRoleError(null);
    try {
      await source.setPlatformRole(person.id, next);
    } catch (e) {
      setRoleError(e instanceof Error ? e.message : 'Could not change the role.');
    } finally {
      setRoleBusy(null);
    }
  };

  /** Hide someone's work from teammates — their manager and admins still see it. */
  const togglePeerVisibility = async (person: RolesPageMember): Promise<void> => {
    if (hideBusy) return;
    setHideBusy(person.id);
    setRoleError(null);
    try {
      await source.setPeerVisibility(person.id, !person.hiddenFromPeers);
    } catch (e) {
      setRoleError(e instanceof Error ? e.message : 'Could not change that.');
    } finally {
      setHideBusy(null);
    }
  };

  // Remove from the roster — NOT destructive, but it cuts their access on
  // their very next request, so a stray click shouldn't be able to do it.
  const [removeTarget, setRemoveTarget] = useState<RolesPageMember | null>(null);
  const [removeBusy, setRemoveBusy] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const confirmRemove = async () => {
    if (!removeTarget) return;
    setRemoveBusy(removeTarget.id);
    setRemoveError(null);
    try {
      await source.removeFromRoster(removeTarget.id);
      setRemoveTarget(null);
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : 'Could not remove this person.');
    } finally {
      setRemoveBusy(null);
    }
  };

  /** Per-team role by user id, for the selected team. */
  const teamRoleById = useMemo(() => {
    const map: Record<string, RolesTeamRole> = {};
    team?.members.forEach((m) => (map[m.userId] = m.role));
    return map;
  }, [team]);

  const allRows: Row[] = useMemo(
    () => roster.map((person) => ({ person, teamRole: teamRoleById[person.id] })),
    [roster, teamRoleById],
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allRows
      .filter((r) => scope !== 'team' || r.teamRole)
      .filter(
        (r) =>
          !q ||
          r.person.name.toLowerCase().includes(q) ||
          r.person.email.toLowerCase().includes(q) ||
          (r.person.teams ?? []).join(' ').toLowerCase().includes(q),
      )
      .sort((a, b) => rankOf(a) - rankOf(b) || a.person.name.localeCompare(b.person.name));
  }, [allRows, query, scope]);

  const onTeam = allRows.filter((r) => r.teamRole);
  const managerCount = onTeam.filter((r) => r.teamRole === 'manager').length;

  return (
    <div className="rt-roles flex flex-col gap-6">
      {showHeader && (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <p className="eyebrow">Roles{scope === 'team' && team ? ` · ${team.name}` : ''}</p>
            <h1 className="h-title text-text-primary">Who runs what.</h1>
            <p className="n-p2 mt-1 text-text-secondary">
              {scope === 'team' && team ? (
                <>
                  Everyone on <span className="text-text-primary">{team.name}</span>, and where
                  they stand — managers run it; members belong to it; admins are platform-wide.
                </>
              ) : (
                <>
                  Everyone in the org — managers run their team; members belong to it; admins are
                  platform-wide.{hasTeamScope ? ' Filter to one team below.' : ''}
                </>
              )}
            </p>
          </div>
          {headerActions && <div className="flex shrink-0 items-center gap-2">{headerActions}</div>}
        </div>
      )}

      {roleError && (
        <p className="rounded-xl border border-error-border bg-error-bg px-4 py-3 text-sm text-error">
          {roleError}
        </p>
      )}

      {error && (
        <div className="flex items-center justify-between rounded-xl border border-error-border bg-error-bg px-4 py-3">
          <span className="flex items-center gap-2 text-sm text-error">
            <AlertTriangleIcon size={15} />
            {error}
          </span>
          {onDismissError && (
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss error"
              className="grid h-7 w-7 place-items-center rounded-lg text-error transition-colors hover:bg-white/5"
            >
              <XIcon size={15} />
            </button>
          )}
        </div>
      )}

      {loading ? (
        loadingSlot ?? null
      ) : (
        <>
          {hasTeamScope && !team && (
            <div className="grid place-items-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] py-10 text-center">
              <div>
                <ShieldCheckIcon size={26} className="mx-auto mb-3 text-text-muted" />
                <p className="n-p2 text-text-primary">No team selected.</p>
                <p className="mt-1 text-sm text-text-secondary">
                  Pick a team in the top bar to manage its roles. The list below still shows
                  everyone.
                </p>
              </div>
            </div>
          )}

          {/* The one list */}
          <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="n-h4 text-text-primary">
                People <span className="text-xs text-text-muted">· {roster.length} in the org</span>
              </h2>
              {team && (
                <span className="text-xs text-text-muted">
                  {managerCount} {managerCount === 1 ? 'manager' : 'managers'} · {onTeam.length} on{' '}
                  {team.name}
                </span>
              )}
            </div>

            {/* Search + the team-membership filter */}
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative min-w-56 flex-1">
                <SearchIcon
                  size={15}
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted"
                />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search people…"
                  aria-label="Search people"
                  className="w-full rounded-xl border border-white/10 bg-white/5 py-2.5 pl-9 pr-3 text-sm text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:outline-none"
                />
              </div>
              {hasTeamScope && (
                <RoleSelect
                  value={scope}
                  onChange={(v) => setScope(v as ScopeFilter)}
                  ariaLabel="Filter by team membership"
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'team', label: team ? team.name : 'This team' },
                  ]}
                  triggerClassName={`w-[170px] ${TRIGGER}`}
                />
              )}
            </div>

            <ul className="flex flex-col gap-2">
              {rows.map(({ person, teamRole }) => {
                const isSelf = person.id === viewerId;
                const canChangeRole = viewerIsAdmin && !isSelf && !person.roleLocked;

                return (
                  <li
                    key={person.id}
                    className="flex flex-col gap-3 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div
                      className={`flex min-w-0 items-center gap-3${onOpenMember ? ' cursor-pointer' : ''}`}
                      onClick={onOpenMember ? () => onOpenMember(person.id) : undefined}
                    >
                      <PersonAvatar name={person.name} avatarUrl={person.avatarUrl ?? undefined} size={36} />
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-text-primary">
                            {person.name}
                          </span>
                          {person.admin && (
                            <span className="flex items-center gap-1 rounded-full border border-primary-border bg-primary-bg px-1.5 py-0.5 text-xs text-primary-light">
                              <ShieldCheckIcon size={11} />
                              {person.roleLabel ?? 'Admin'}
                            </span>
                          )}
                          {person.invited && (
                            <span className="rounded-full border border-white/10 bg-white/5 px-1.5 py-0.5 text-xs text-text-muted">
                              Not signed in
                            </span>
                          )}
                          {isSelf && <span className="text-xs text-text-dim">(you)</span>}
                        </span>
                        <span className="truncate text-xs text-text-muted">{person.email}</span>
                      </div>
                    </div>

                    {/* One dropdown per row: the platform role. Team membership +
                        Manager/Member live on the Teams page — shown here as a
                        plain label, not a second control. */}
                    <div className="flex shrink-0 items-center gap-3">
                      {team && teamRole && (
                        <span
                          className="flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs"
                          style={{
                            borderColor: mix(ROLE_META[teamRole].color, 33),
                            background: mix(ROLE_META[teamRole].color, 12),
                            color: ROLE_META[teamRole].color,
                          }}
                          title={`${ROLE_META[teamRole].label} on ${team.name} — change on the Teams page`}
                        >
                          {React.createElement(ROLE_META[teamRole].icon, { size: 11 })}
                          {ROLE_META[teamRole].label}
                        </span>
                      )}

                      {canChangeRole ? (
                        <div
                          className={
                            roleBusy === person.id ? 'pointer-events-none opacity-50' : undefined
                          }
                        >
                          <RoleSelect
                            value={person.admin ? 'admin' : 'member'}
                            onChange={(v) => void changePlatformRole(person, v as 'admin' | 'member')}
                            ariaLabel={`Platform role for ${person.name}`}
                            options={[
                              { value: 'member', label: 'Member' },
                              { value: 'admin', label: 'Admin' },
                            ]}
                            triggerClassName="rounded-full border border-white/10 bg-white/5 py-1.5 pl-3 pr-8 text-xs font-medium text-text-secondary"
                          />
                        </div>
                      ) : (
                        <span className="flex items-center gap-1.5 text-xs font-medium text-text-secondary">
                          <ShieldCheckIcon size={13} className="text-text-dim" />
                          {person.roleLabel ?? (person.admin ? 'Admin' : 'Member')}
                        </span>
                      )}

                      {viewerIsAdmin && !isSelf && (
                        <button
                          type="button"
                          onClick={() => void togglePeerVisibility(person)}
                          disabled={hideBusy === person.id}
                          title={
                            person.hiddenFromPeers
                              ? `${person.name}'s work is hidden from teammates — their manager and admins still see it`
                              : `Hide ${person.name}'s work from teammates`
                          }
                          aria-label={
                            person.hiddenFromPeers
                              ? `Unhide ${person.name}`
                              : `Hide ${person.name} from teammates`
                          }
                          className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-colors hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50 ${person.hiddenFromPeers ? 'bg-error-bg text-error' : 'text-text-muted hover:text-text-primary'}`}
                        >
                          {person.hiddenFromPeers ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
                        </button>
                      )}

                      {canChangeRole && (
                        <button
                          type="button"
                          onClick={() => setRemoveTarget(person)}
                          disabled={removeBusy === person.id}
                          title={`Remove ${person.name} from the roster`}
                          aria-label={`Remove ${person.name} from the roster`}
                          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-error disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <TrashIcon size={14} />
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}

              {rows.length === 0 && (
                <li className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] py-8 text-center text-sm text-text-secondary">
                  {query || scope !== 'all' ? (
                    <>
                      No one matches these filters.{' '}
                      <button
                        type="button"
                        onClick={() => {
                          setQuery('');
                          setScope('all');
                        }}
                        className="text-primary-light hover:underline"
                      >
                        <XIcon size={12} className="mr-0.5 inline" />
                        Clear
                      </button>
                    </>
                  ) : (
                    'Nobody on the roster yet.'
                  )}
                </li>
              )}
            </ul>
          </div>

          {/* Reporting lines — a setup task done once, on the page already
              about who runs what. */}
          {orgNodes && unassigned && unassigned.length > 0 && (
            <UnassignedPanel
              people={unassigned}
              nodes={orgNodes}
              canEdit={canEditLines}
              setManager={(id, managerId) => source.setManager(id, managerId)}
            />
          )}
          {orgNodes && (
            <ReportingLinesPanel
              nodes={orgNodes}
              canEdit={canEditLines}
              setManager={(id, managerId) => source.setManager(id, managerId)}
            />
          )}
        </>
      )}

      {removeTarget && (
        <ConfirmRemove
          person={removeTarget}
          busy={removeBusy === removeTarget.id}
          error={removeError}
          onConfirm={() => void confirmRemove()}
          onClose={() => setRemoveTarget(null)}
        />
      )}
    </div>
  );
};
