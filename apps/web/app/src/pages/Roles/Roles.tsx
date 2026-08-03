import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Crown,
  Search,
  ShieldCheck,
  Trash2,
  Eye,
  EyeOff,
  Upload,
  UserPlus,
  User as UserIcon,
  X,
} from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { Select } from '@components/Select';
import { UnassignedPanel } from '../Overview/UnassignedPanel';
import { ReportingLinesPanel } from './ReportingLinesPanel';
import { useOrgSource } from '@data/orgSource';
import { selectCurrentUser, selectIsAdmin } from '@store/slices/userSlice';
import {
  clearTeamsError,
  fetchRoster,
  fetchTeams,
  selectRoster,
  selectSelectedTeam,
  selectTeamsError,
  selectTeams,
} from '@store/slices/teamsSlice';
import { usersApi } from '@services/api';
import { UserAvatar } from '@components/UserAvatar';
import { ImportRosterModal } from '@components/Teams/ImportRosterModal';
import { AddMemberModal } from '@components/Teams/AddMemberModal';
import ConfirmDialog from '@components/Feedback/ConfirmDialog';
import type { TeamMember, TeamRole } from '@appTypes/models';

/**
 * Roles — ONE list of people, for the team selected in the top bar.
 *
 * It used to be two cards (this team's roster, then a platform-wide "Everyone"
 * directory) plus a third search box for adding people. Anyone on the team was
 * therefore rendered TWICE on one page, once with controls and once without,
 * which is duplication rather than structure.
 *
 * Roles are per-team and the directory is platform-wide, but that's a fact about
 * the data, not a requirement on the layout: one row per person can carry both.
 * On the team → the row shows their role and a remove control. Not on the team →
 * the row just shows who they are. Same list, same person, one place.
 *
 * TEAM STAFFING IS NOT DONE HERE. There's deliberately no add-to-team control:
 * people are put on teams from the Teams page. Note the consequence — Teams is
 * requireAdmin while this page is requireStaff, so a team manager who isn't a
 * platform admin can change roles and remove people but cannot add them. That's
 * a policy choice, not an oversight; if managers need to staff their own teams,
 * the add control belongs back here (or Teams needs to open up to managers).
 *
 * The header's "Import members" button (admin-only) is a different job: CSV
 * import into the ORGANIZATION, no team assignment — same modal the Teams
 * flow uses.
 */

/** Membership filter — the thing the two old lists used to express structurally. */
type ScopeFilter = 'all' | 'team';

/** Reads a theme CSS var at runtime — ROLE_META.color feeds an inline `style`
 *  (with an alpha suffix appended), so it needs a resolved hex, not `var()`. */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

// Distinct from the source colors (Gmail amber, Jira indigo) — this is a role
// distinction, not an integration one, so it shouldn't borrow their meaning.
const ROLE_META: Record<TeamRole, { label: string; icon: typeof Crown; color: string }> = {
  manager: { label: 'Manager', icon: Crown, color: cssVar('--color-tag-purple', '#c9c9c9') },
  member: { label: 'Member', icon: UserIcon, color: cssVar('--color-text-secondary', '#a0a0a0') },
};

/** A person as this page needs them: who they are, plus their standing on the
 *  selected team (if any). */
interface Row {
  person: TeamMember;
  /** Their per-team role, or undefined when they're not on the selected team. */
  teamRole?: TeamRole;
}

/**
 * Sort rank — most authority first: platform admins, then the team's managers,
 * then its members, then everyone else in the org.
 *
 * Admins were previously sorted only by their per-team role, which left them
 * wherever their name happened to fall. That's how you end up removing one by
 * mistake: the row you don't expect to be there is the row you're least careful
 * around.
 */
const rankOf = (row: Row): number => {
  if (row.person.role === 'Admin') return 0;
  if (row.teamRole === 'manager') return 1;
  if (row.teamRole === 'member') return 2;
  return 3; // not on this team
};

export const Roles: React.FC = () => {
  const dispatch = useAppDispatch();
  const me = useAppSelector(selectCurrentUser);
  // Reporting-line editing moved here from Overview; both need the org source.
  const org = useOrgSource();
  const isAdmin = useAppSelector(selectIsAdmin);
  const team = useAppSelector(selectSelectedTeam);
  const roster = useAppSelector(selectRoster);
  const error = useAppSelector(selectTeamsError);

  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<ScopeFilter>('all');
  // Org-level CSV import — adds people to the org, never to a team.
  const [showImport, setShowImport] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const allTeams = useAppSelector(selectTeams);
  /** The X only ARMS a removal — see the confirm row below. */

  // Platform role (admin ⇄ member) — DB-authoritative via PATCH /users/:id/role.
  // Only admins see the dropdown; the API additionally forbids changing your own.
  const [roleBusy, setRoleBusy] = useState<string | null>(null);
  const [hideBusy, setHideBusy] = useState<string | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);
  const changePlatformRole = async (person: TeamMember, next: 'admin' | 'member') => {
    if (roleBusy || (person.role === 'Admin') === (next === 'admin')) return;
    setRoleBusy(person.id);
    setRoleError(null);
    try {
      await usersApi.setRole(person.id, next);
      await dispatch(fetchRoster());
    } catch (e) {
      setRoleError(e instanceof Error ? e.message : 'Could not change the role.');
    } finally {
      setRoleBusy(null);
    }
  };

  /** Hide someone's work from teammates — their manager and admins still see it. */
  const togglePeerVisibility = async (person: TeamMember): Promise<void> => {
    if (hideBusy) return;
    setHideBusy(person.id);
    setRoleError(null);
    try {
      await usersApi.setPeerVisibility(person.id, !person.hideFromPeers);
      await dispatch(fetchRoster());
    } catch (e) {
      setRoleError(e instanceof Error ? e.message : 'Could not change that.');
    } finally {
      setHideBusy(null);
    }
  };

  // Remove from the roster — NOT destructive, see usersApi.remove's doc comment.
  // Confirm-gated: this cuts their access on their very next request, so a
  // stray click shouldn't be able to do it.
  const [removeTarget, setRemoveTarget] = useState<TeamMember | null>(null);
  const [removeBusy, setRemoveBusy] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const confirmRemove = async () => {
    if (!removeTarget) return;
    setRemoveBusy(removeTarget.id);
    setRemoveError(null);
    try {
      await usersApi.remove(removeTarget.id);
      await dispatch(fetchRoster());
      setRemoveTarget(null);
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : 'Could not remove this person.');
    } finally {
      setRemoveBusy(null);
    }
  };

  useEffect(() => {
    dispatch(fetchTeams());
    dispatch(fetchRoster());
  }, [dispatch]);

  /** Per-team role by user id, for the selected team. */
  const teamRoleById = useMemo(() => {
    const map: Record<string, TeamRole> = {};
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
          r.person.email.toLowerCase().includes(q),
      )
      .sort((a, b) => rankOf(a) - rankOf(b) || a.person.name.localeCompare(b.person.name));
  }, [allRows, query, scope]);

  const onTeam = allRows.filter((r) => r.teamRole);
  const managerCount = onTeam.filter((r) => r.teamRole === 'manager').length;

  return (
    <div className="flex flex-col gap-6">
      {/* Header — eyebrow/subtitle track the "All"/team filter below, not just
          the ambient top-bar switcher, so they describe what's actually shown. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="eyebrow">Roles{scope === 'team' && team ? ` · ${team.name}` : ''}</p>
          <h1 className="h-title text-text-primary">Who runs what.</h1>
          <p className="n-p2 mt-1 text-text-secondary">
            {scope === 'team' && team ? (
              <>
                Everyone on <span className="text-text-primary">{team.name}</span>, and where they
                stand — managers run it; members belong to it; admins are platform-wide.
              </>
            ) : (
              <>
                Everyone in the org — managers run their team; members belong to it; admins are
                platform-wide. Filter to one team below.
              </>
            )}
          </p>
        </div>

        {/* Org-level roster changes — both endpoints are admin-only, so are the
            buttons. Add is the single-person path; Import is the bulk one. */}
        {me?.role === 'admin' && (
          <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="flex shrink-0 items-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110"
          >
            <UserPlus size={15} />
            Add members
          </button>
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="flex shrink-0 items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3.5 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-white/10"
          >
            <Upload size={15} />
            Import members
          </button>
          </div>
        )}
      </div>

      {roleError && (
        <p className="rounded-xl border border-error-border bg-error-bg px-4 py-3 text-sm text-error">
          {roleError}
        </p>
      )}

      {removeError && (
        <p className="rounded-xl border border-error-border bg-error-bg px-4 py-3 text-sm text-error">
          {removeError}
        </p>
      )}

      {error && (
        <div className="flex items-center justify-between rounded-xl border border-error-border bg-error-bg px-4 py-3">
          <span className="flex items-center gap-2 text-sm text-error">
            <AlertTriangle size={15} />
            {error}
          </span>
          <button
            type="button"
            onClick={() => dispatch(clearTeamsError())}
            aria-label="Dismiss error"
            className="grid h-7 w-7 place-items-center rounded-lg text-error transition-colors hover:bg-white/5"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {!team && (
        <div className="grid place-items-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] py-10 text-center">
          <div>
            <ShieldCheck className="mx-auto mb-3 text-text-muted" size={26} />
            <p className="n-p2 text-text-primary">No team selected.</p>
            <p className="mt-1 text-sm text-text-secondary">
              Pick a team in the top bar to manage its roles. The list below still shows everyone.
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
            <Search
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
          <Select
            value={scope}
            onChange={(v) => setScope(v as ScopeFilter)}
            ariaLabel="Filter by team membership"
            options={[
              { value: 'all', label: 'All' },
              { value: 'team', label: team ? team.name : 'This team' },
            ]}
            className="w-[170px]"
          />
        </div>

        <ul className="flex flex-col gap-2">
          {rows.map(({ person, teamRole }) => {
            const isSelf = person.id === me?.id;

            return (
              <li
                key={person.id}
                className="flex flex-col gap-3 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <UserAvatar name={person.name} avatarUrl={person.avatarUrl} size={36} />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-text-primary">{person.name}</span>
                      {person.role === 'Admin' && (
                        <span className="flex items-center gap-1 rounded-full border border-primary-border bg-primary-bg px-1.5 py-0.5 text-xs text-primary-light">
                          <ShieldCheck size={11} />
                          Admin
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

                {
                  /* Roles page sets ONLY the platform role (admin ⇄ user), via
                     the dropdown below. Team membership + Manager/Member live
                     on the Teams page — shown here as a plain label, not a
                     second control, so there's one dropdown per row, not two. */
                  <div className="flex shrink-0 items-center gap-3">
                    {team && teamRole && (
                      <span
                        className="flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs"
                        style={{
                          borderColor: `${ROLE_META[teamRole].color}55`,
                          background: `${ROLE_META[teamRole].color}1e`,
                          color: ROLE_META[teamRole].color,
                        }}
                        title={`${ROLE_META[teamRole].label} on ${team.name} — change on the Teams page`}
                      >
                        {React.createElement(ROLE_META[teamRole].icon, { size: 11 })}
                        {ROLE_META[teamRole].label}
                      </span>
                    )}

                    {me?.role === 'admin' && !isSelf ? (
                      <div
                        className={roleBusy === person.id ? 'pointer-events-none opacity-50' : undefined}
                      >
                        <Select
                          value={person.role === 'Admin' ? 'admin' : 'member'}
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
                        <ShieldCheck size={13} className="text-text-dim" />
                        {person.role === 'Admin' ? 'Admin' : 'Member'}
                      </span>
                    )}

                    {me?.role === 'admin' && !isSelf && (
                      <button
                        type="button"
                        onClick={() => void togglePeerVisibility(person)}
                        disabled={hideBusy === person.id}
                        title={person.hideFromPeers
                          ? `${person.name}'s work is hidden from teammates — their manager and admins still see it`
                          : `Hide ${person.name}'s work from teammates`}
                        aria-label={person.hideFromPeers ? `Unhide ${person.name}` : `Hide ${person.name} from teammates`}
                        className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-colors hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50 ${person.hideFromPeers ? 'bg-error-bg text-error' : 'text-text-muted hover:text-text-primary'}`}
                      >
                        {person.hideFromPeers ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    )}

                    {me?.role === 'admin' && !isSelf && (
                      <button
                        type="button"
                        onClick={() => setRemoveTarget(person)}
                        disabled={removeBusy === person.id}
                        title={`Remove ${person.name} from the roster`}
                        aria-label={`Remove ${person.name} from the roster`}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-error disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                }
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
                    <X size={12} className="mr-0.5 inline" />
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

      {showAdd && (
        <AddMemberModal
          teams={allTeams}
          onClose={() => setShowAdd(false)}
          onAdded={() => {
            void dispatch(fetchRoster());
          }}
        />
      )}

      {showImport && (
        <ImportRosterModal
          onClose={() => setShowImport(false)}
          onImported={() => {
            // New people land in the org roster with no team — pull them in.
            void dispatch(fetchRoster());
          }}
        />
      )}

      {/* Reporting lines. These used to sit on Overview, which is the wrong place —
          that page answers "what is happening"; assigning a manager is a setup task
          done once, and this is the page already about who runs what. */}
      {org.isReal && org.unassigned.length > 0 && (
        <UnassignedPanel people={org.unassigned} nodes={org.nodes} canEdit={isAdmin} />
      )}
      {org.isReal && <ReportingLinesPanel nodes={org.nodes} canEdit={isAdmin} />}

      {removeTarget && (
        <ConfirmDialog
          title={`Remove ${removeTarget.name}?`}
          message={`They'll disappear from every page immediately and won't be able to sign in. Their data stays exactly as it is — nothing is deleted. If they sign in again, they're automatically restored and reappear everywhere on their own.`}
          confirmLabel="Remove"
          confirmIcon={Trash2}
          onConfirm={() => void confirmRemove()}
          onClose={() => setRemoveTarget(null)}
        />
      )}
    </div>
  );
};

export default Roles;
