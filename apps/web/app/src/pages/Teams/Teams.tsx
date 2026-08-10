import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import {
  Users,
  UserCheck,
  Plus,
  Trash2,
  Pencil,
  X,
  Check,
  UserPlus,
  Search,
  Mail,
  AlertTriangle,
  Loader2,
  Upload,
} from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectIsAdmin } from '@store/slices/userSlice';
import { ImportRosterModal } from '@components/Teams/ImportRosterModal';
import {
  selectTeams,
  selectRoster,
  selectTeamsError,
  clearTeamsError,
  fetchTeams,
  fetchRoster,
  createTeam,
  renameTeam,
  deleteTeam,
  assignMembers,
  unassignMember,
  setMemberRole,
  inviteMember,
  inviteToTeam,
} from '@store/slices/teamsSlice';
import { timeAgo, STATUS_META, StatVitalCard } from '@components/Dashboard';
import { Select } from '@components/Select';
import { UserAvatar } from '@components/UserAvatar';
import { useToast } from '@components/Feedback/ToastProvider';
import ConfirmDialog from '@components/Feedback/ConfirmDialog';
import { JoinRequestsPanel } from '@components/Teams/JoinRequestsPanel';
import { ClimbFloors } from '@components/Teams/ClimbFloors';
import type { Team, TeamMember, TeamRole } from '@appTypes/models';
import { invitesApi, nameFromEmail, type ApiPendingInvite } from '@services/api';
import { cssVar, withAlpha } from '@services/theme';

/* ------------------------------------------------------------- helpers ----- */

/** Photo when we have one, else a two-letter initials chip (shared UserAvatar). */
const Avatar: React.FC<{ member: TeamMember; size?: number; ringColor?: string }> = ({
  member,
  size = 36,
  ringColor,
}) => (
  <UserAvatar name={member.name} avatarUrl={member.avatarUrl} size={size} ringColor={ringColor} />
);

/** Overlapping avatar row for a team card. */
const AvatarStack: React.FC<{ members: TeamMember[]; max?: number }> = ({ members, max = 4 }) => {
  if (members.length === 0) return null;
  const shown = members.slice(0, max);
  const extra = members.length - shown.length;
  return (
    <div className="flex shrink-0 items-center">
      {shown.map((m) => (
        <span key={m.id} className="-ml-2 shrink-0 rounded-full ring-2 ring-surface first:ml-0">
          <Avatar member={m} size={22} />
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

const emailIsValid = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

/* Shared button recipes — the same token classes the Settings/Tasks pages use. */
const BTN_PRIMARY =
  'inline-flex h-11 items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-70';
const BTN_SECONDARY =
  'inline-flex h-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-70';
/* Quiet toolbar-sized variants for the Rename/Delete/Add-members row. */
const BTN_XS_SECONDARY =
  'inline-flex h-[26px] items-center justify-center rounded-md border border-white/10 bg-white/5 px-2 text-xs font-medium text-text-secondary transition-colors hover:bg-white/10 hover:text-text-primary';
const BTN_XS_DANGER =
  'inline-flex h-[26px] items-center justify-center rounded-md bg-error px-2 text-xs font-medium text-white transition-[filter] hover:brightness-110';

// Deterministic tint when a team doesn't carry its own — the same six team
// hues the Overview graph uses, so a team reads as one colour everywhere.
// The accent stays reserved for the single load-bearing element per screen.

const TEAM_COLORS = ['#adadad', '#8a8a8a', '#676767', '#4f4f4f', '#c9c9c9'];
const hashStr = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
};
const teamColor = (team: Team) => team.color ?? TEAM_COLORS[hashStr(team.id) % TEAM_COLORS.length];

/** On-theme monogram (1–2 letters) in place of an emoji. */
const teamInitials = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : name.slice(0, 2);
  return letters.toUpperCase();
};

/* -------------------------------------------------------------- page ------- */

/**
 * Admin Teams — a single page for the whole team lifecycle: create a team,
 * rename/delete it, and assign/remove members. Master–detail: pick a team on
 * the left, manage it on the right. Backed by team-management-api via the
 * teams slice thunks — every mutation persists to Cosmos.
 */
export const Teams: React.FC = () => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const toast = useToast();
  const teams = useAppSelector(selectTeams);
  const roster = useAppSelector(selectRoster);
  const error = useAppSelector(selectTeamsError);

  // Hydrate from the API on entry (idempotent — cheap refetch keeps it fresh).
  useEffect(() => {
    dispatch(fetchTeams());
    dispatch(fetchRoster());
  }, [dispatch]);

  // id → member over the full roster (mock + invited), so team memberIds resolve.
  const membersById = useMemo(
    () => Object.fromEntries(roster.map((m) => [m.id, m])) as Record<string, TeamMember>,
    [roster],
  );

  // Summary-strip numbers (many-to-many, so "people assigned" is a unique count).
  const assignedIds = useMemo(() => new Set(teams.flatMap((t) => t.memberIds)), [teams]);
  const peopleAssigned = assignedIds.size;
  const pendingInvites = useMemo(
    () => [...assignedIds].filter((id) => membersById[id]?.invited).length,
    [assignedIds, membersById],
  );
  const sizeSpark = teams.map((t) => t.memberIds.length);
  const inviteSpark = teams.map((t) => t.memberIds.filter((id) => membersById[id]?.invited).length);
  const spark = (a: number[]) => (a.length ? a : [0]);

  const [selectedId, setSelectedId] = useState<string | null>(teams[0]?.id ?? null);
  const [teamQuery, setTeamQuery] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [showRename, setShowRename] = useState(false);
  const [showAddMembers, setShowAddMembers] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const isAdmin = useAppSelector(selectIsAdmin);
  // Member the bin has armed for removal — armed, not removed.
  const [pendingRemoval, setPendingRemoval] = useState<TeamMember | null>(null);
  // Outstanding org invitations (admin-only read) — the ones carrying a teamId
  // render as pending rows on that team's card until they're accepted.
  const [orgInvites, setOrgInvites] = useState<ApiPendingInvite[]>([]);
  const [revokingInvite, setRevokingInvite] = useState<string | null>(null);
  const refreshInvites = useCallback(() => {
    if (!isAdmin) return;
    invitesApi
      .listPending()
      .then(setOrgInvites)
      .catch(() => {
        /* transient / not permitted — pending rows just stay hidden */
      });
  }, [isAdmin]);
  useEffect(() => {
    refreshInvites();
  }, [refreshInvites]);

  const revokeInvite = async (inv: ApiPendingInvite) => {
    setRevokingInvite(inv.id);
    try {
      await invitesApi.revoke(inv.id);
      toast.success(`Invitation to ${inv.email} revoked`);
      refreshInvites();
    } catch {
      toast.error('Could not revoke the invitation.');
    } finally {
      setRevokingInvite(null);
    }
  };
  // A destructive request is in flight. Only one confirm dialog is ever open, so
  // one flag serves both — it disables the confirm button, which is what stops a
  // double-click from dispatching the same delete twice.
  const [busy, setBusy] = useState(false);

  const selected = teams.find((t) => t.id === selectedId) ?? null;

  // "View person" — their analytics page (story mode etc.), the same
  // destination the Climb nodes navigate to. Row management (role, remove)
  // stays on the row itself.
  const openMemberAnalytics = (memberId: string) => {
    const m = membersById[memberId];
    navigate(`/analytics/${memberId}`, {
      state: { name: m?.name, team: selected?.name },
    });
  };

  // Teams arrive async — once they land (or the selected one is deleted
  // elsewhere), settle the master–detail selection on the first team.
  useEffect(() => {
    if (!selected && teams.length > 0) setSelectedId(teams[0].id);
  }, [selected, teams]);

  const visibleTeams = useMemo(() => {
    const q = teamQuery.trim().toLowerCase();
    return q ? teams.filter((t) => t.name.toLowerCase().includes(q)) : teams;
  }, [teams, teamQuery]);

  const handleCreate = async (name: string, description: string, memberIds: string[]) => {
    try {
      const created = await dispatch(createTeam({ name, description, memberIds })).unwrap();
      setSelectedId(created.id);
      setShowCreate(false);
      toast.success(`${name} created`);
    } catch {
      /* server message lands in the slice error banner; keep the modal open */
    }
  };

  const handleDelete = async (id: string) => {
    const name = teams.find((t) => t.id === id)?.name;
    setBusy(true);
    try {
      await dispatch(deleteTeam(id)).unwrap();
      if (selectedId === id) {
        const remaining = teams.filter((t) => t.id !== id);
        setSelectedId(remaining[0]?.id ?? null);
      }
      toast.success(name ? `${name} deleted` : 'Team deleted');
      setShowDelete(false);
    } catch {
      // Surfaced via the error banner. The dialog stays open: closing it on a
      // failure reads as "done", and the team is still there.
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Page header */}
      <div className="flex items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <p className="eyebrow">Teams</p>
          <h1 className="h-title text-text-primary">Build your teams.</h1>
          <p className="n-p2 mt-1 text-text-secondary">
            Create teams and assign people — a member can sit on more than one.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowImport(true)}
              className={BTN_SECONDARY}
            >
              <Upload size={16} className="mr-2" />
              Import roster
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className={BTN_PRIMARY}
          >
            <Plus size={16} className="mr-2" />
            Create team
          </button>
        </div>
      </div>

      {/* Server error banner (create conflicts, permission errors, …) */}
      {error && (
        <div className="flex items-center justify-between rounded-xl border border-error-border bg-error-bg px-4 py-3">
          <span className="flex items-center gap-2 n-p3 text-error">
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

      {/* Summary strip — mirrors the Overview stat cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatVitalCard
          icon={Users}
          label="Teams"
          value={teams.length}
          caption="across your org"
          accent={cssVar('--color-primary', '#ececec')}
          accentBg="var(--color-primary-bg)"
          accentBorder="var(--color-primary-border)"
          sparkline={spark(sizeSpark)}
        />
        <StatVitalCard
          icon={UserCheck}
          label="People assigned"
          value={peopleAssigned}
          caption="unique members staffed"
          accent={cssVar('--color-primary', '#ececec')}
          accentBg="var(--color-primary-bg)"
          accentBorder="var(--color-primary-border)"
          sparkline={spark(sizeSpark)}
        />
        <StatVitalCard
          icon={Mail}
          label="Yet to sign in"
          value={pendingInvites}
          caption={pendingInvites > 0 ? 'assigned, not signed in yet' : 'everyone has signed in'}
          accent="#E0A83E"
          accentBg="rgba(224, 168, 62, 0.1)"
          accentBorder="rgba(224, 168, 62, 0.2)"
          sparkline={spark(inviteSpark)}
        />
      </div>

      {/* Pending "request to join a team" submissions — approve to add members. */}
      <JoinRequestsPanel />

      {/* Climb-stage floors — org-wide, mock data until real judgment signals land. */}
      <ClimbFloors />

      {teams.length === 0 ? (
        /* First-run empty state */
        <div className="grid place-items-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] py-20 text-center">
          <div>
            <Users className="mx-auto mb-3 text-text-muted" size={30} />
            <p className="n-p2 text-text-primary">No teams yet.</p>
            <p className="n-p3 mt-1 text-text-secondary">
              Create your first team to start assigning people.
            </p>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className={`${BTN_PRIMARY} mt-5`}
            >
              <Plus size={16} className="mr-2" />
              Create team
            </button>
          </div>
        </div>
      ) : (
        /* Master–detail */
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Left: team list */}
          <div className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-white/5 p-3 lg:col-span-1">
            {/* Search */}
            <div className="relative mb-1">
              <Search
                size={15}
                className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted"
              />
              <input
                value={teamQuery}
                onChange={(e) => setTeamQuery(e.target.value)}
                placeholder="Search teams…"
                aria-label="Search teams"
                className="w-full rounded-xl border border-white/10 bg-white/5 py-2.5 pl-9 pr-3 n-p3 text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
              />
            </div>

            {visibleTeams.length > 0 ? (
              visibleTeams.map((team) => {
                const isActive = team.id === selectedId;
                const color = teamColor(team);
                const members = team.memberIds.map((id) => membersById[id]).filter(Boolean);
                return (
                  <button
                    key={team.id}
                    type="button"
                    onClick={() => setSelectedId(team.id)}
                    className={clsx(
                      'flex items-center gap-3 rounded-xl border px-3 py-3 text-left transition-colors',
                      isActive
                        ? 'border-primary-border bg-primary-bg'
                        : 'border-transparent hover:bg-white/5',
                    )}
                  >
                    <span
                      className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border n-label-semibold"
                      style={{ backgroundColor: withAlpha(color, 0.12), borderColor: withAlpha(color, 0.2), color }}
                    >
                      {teamInitials(team.name)}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span
                        className={clsx(
                          'truncate n-p3-medium',
                          isActive ? 'text-primary-light' : 'text-text-primary',
                        )}
                      >
                        {team.name}
                      </span>
                      <span className="n-label-regular text-text-muted">
                        {team.memberIds.length}{' '}
                        {team.memberIds.length === 1 ? 'member' : 'members'}
                      </span>
                    </span>
                    <AvatarStack members={members} max={2} />
                  </button>
                );
              })
            ) : (
              <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-10 text-center">
                <p className="n-p3 text-text-secondary">No teams match “{teamQuery}”.</p>
              </div>
            )}
          </div>

          {/* Right: selected team detail */}
          <div className="lg:col-span-2">
            {selected ? (
              <TeamDetail
                key={selected.id}
                team={selected}
                allTeams={teams}
                membersById={membersById}
                pendingInvites={orgInvites.filter((i) => i.teamId === selected.id)}
                revokingInviteId={revokingInvite}
                onRevokeInvite={revokeInvite}
                onSelectTeam={setSelectedId}
                onSelectMember={openMemberAnalytics}
                onRename={() => setShowRename(true)}
                onDelete={() => setShowDelete(true)}
                onAddMembers={() => setShowAddMembers(true)}
                onRemoveMember={setPendingRemoval}
                onSetRole={(userId, role) =>
                  dispatch(setMemberRole({ teamId: selected.id, userId, role }))
                }
              />
            ) : (
              <div className="grid h-full min-h-[240px] place-items-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] p-8 text-center">
                <div>
                  <Users className="mx-auto mb-3 text-text-muted" size={28} />
                  <p className="n-p2 text-text-primary">Select a team to manage it.</p>
                  <p className="n-p3 mt-1 text-text-secondary">
                    Or create a new one from the top right.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create team modal */}
      {showCreate && (
        <TeamFormModal
          title="Create team"
          submitLabel="Create team"
          withMembers
          onClose={() => setShowCreate(false)}
          onSubmit={handleCreate}
        />
      )}

      {/* Rename team modal */}
      {showRename && selected && (
        <TeamFormModal
          title="Rename team"
          submitLabel="Save changes"
          initialName={selected.name}
          initialDescription={selected.description ?? ''}
          onClose={() => setShowRename(false)}
          onSubmit={async (name, description) => {
            try {
              await dispatch(renameTeam({ id: selected.id, name, description })).unwrap();
              setShowRename(false);
              toast.success('Team updated');
            } catch {
              /* conflict / permission error — surfaced via the error banner */
            }
          }}
        />
      )}

      {/* Add members modal */}
      {showAddMembers && selected && (
        <AddMembersModal
          team={selected}
          onInvited={refreshInvites}
          onClose={() => setShowAddMembers(false)}
          onConfirm={async (memberIds) => {
            try {
              await dispatch(assignMembers({ teamId: selected.id, memberIds })).unwrap();
              setShowAddMembers(false);
              toast.success(`${memberIds.length} ${memberIds.length === 1 ? 'person' : 'people'} added`);
            } catch {
              /* surfaced via the error banner */
            }
          }}
        />
      )}

      {/* Bulk roster import (admin only) */}
      {showImport && (
        <ImportRosterModal
          onClose={() => setShowImport(false)}
          onImported={(result) => {
            // Bring the new people into the roster immediately.
            dispatch(fetchRoster());
            if (result.created.length > 0) {
              toast.success(
                `${result.created.length} ${result.created.length === 1 ? 'person' : 'people'} imported`,
              );
            } else {
              toast.info('No new people were added.');
            }
          }}
        />
      )}

      {/* Delete-team confirmation */}
      {showDelete && selected && (
        <ConfirmDialog
          title="Delete team"
          message={
            <>
              Delete <span className="n-p3-medium text-text-primary">{selected.name}</span>?{' '}
              {selected.memberIds.length > 0 ? (
                <>
                  {selected.memberIds.length}{' '}
                  {selected.memberIds.length === 1 ? 'member' : 'members'} will be unassigned from
                  this team.
                </>
              ) : (
                'This team has no members.'
              )}{' '}
              This can’t be undone.
            </>
          }
          confirmLabel="Delete team"
          busyLabel="Deleting…"
          busy={busy}
          onClose={() => setShowDelete(false)}
          onConfirm={() => handleDelete(selected.id)}
        />
      )}

      {/* Remove-member confirmation */}
      {pendingRemoval && selected && (
        <ConfirmDialog
          title="Remove member"
          message={
            <>
              Remove{' '}
              <span className="n-p3-medium text-text-primary">{pendingRemoval.name}</span> from{' '}
              <span className="n-p3-medium text-text-primary">{selected.name}</span>? They stay on
              the roster and on any other teams.
            </>
          }
          confirmLabel="Remove member"
          busyLabel="Removing…"
          busy={busy}
          onClose={() => setPendingRemoval(null)}
          onConfirm={async () => {
            setBusy(true);
            try {
              // Await the server. Toasting on dispatch alone announced a removal
              // that may never have happened — the banner would report the
              // failure while the toast said it worked.
              await dispatch(
                unassignMember({ teamId: selected.id, memberId: pendingRemoval.id }),
              ).unwrap();
              toast.success(`${pendingRemoval.name} removed from ${selected.name}`);
              setPendingRemoval(null);
            } catch {
              /* surfaced via the error banner — leave the dialog open */
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
    </div>
  );
};

/* ---------------------------------------------------------------- Detail --- */

interface TeamDetailProps {
  team: Team;
  /** Every team, so each member row can show the other teams they're on. */
  allTeams: Team[];
  membersById: Record<string, TeamMember>;
  /** Outstanding org invitations carrying THIS team — pending rows until accepted. */
  pendingInvites: ApiPendingInvite[];
  revokingInviteId: string | null;
  onRevokeInvite: (invite: ApiPendingInvite) => void;
  /** Jump the master–detail selection to another team (from an "also on" chip). */
  onSelectTeam: (teamId: string) => void;
  /** Open the member's analytics page. */
  onSelectMember: (memberId: string) => void;
  onRename: () => void;
  onDelete: () => void;
  /** Arms the removal — the page confirms before anything is unassigned. */
  onAddMembers: () => void;
  onRemoveMember: (member: TeamMember) => void;
  /** Set a member's role ON THIS TEAM (manager ⇄ member). */
  onSetRole: (userId: string, role: TeamRole) => void;
}

const TeamDetail: React.FC<TeamDetailProps> = ({
  team,
  allTeams,
  membersById,
  pendingInvites,
  revokingInviteId,
  onRevokeInvite,
  onSelectTeam,
  onSelectMember,
  onRename,
  onDelete,
  onAddMembers,
  onRemoveMember,
  onSetRole,
}) => {
  // Per-team role lookup — a member is 'member' unless the team marks them 'manager'.
  const roleOf = (userId: string): TeamRole =>
    (team.members.find((mm) => mm.userId === userId)?.role ?? 'member') as TeamRole;
  const members = team.memberIds.map((id) => membersById[id]).filter(Boolean);
  const color = teamColor(team);
  // Creator comes back as a user id — resolve to a first name via the roster.
  const creatorFirstName = membersById[team.createdBy]?.name.split(' ')[0] ?? 'admin';

  const [memberQuery, setMemberQuery] = useState('');
  const visibleMembers = useMemo(() => {
    const q = memberQuery.trim().toLowerCase();
    const filtered = q
      ? members.filter((m) => m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q))
      : members;
    // Managers first — they run the team, so surface them at the top; then A–Z.
    const isMgr = (id: string) =>
      team.members.find((mm) => mm.userId === id)?.role === 'manager';
    return [...filtered].sort(
      (a, b) => (isMgr(b.id) ? 1 : 0) - (isMgr(a.id) ? 1 : 0) || a.name.localeCompare(b.name),
    );
  }, [members, memberQuery, team.members]);

  return (
    <div className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
      {/* Header row */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span
            className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border n-h4"
            style={{ backgroundColor: withAlpha(color, 0.12), borderColor: withAlpha(color, 0.2), color }}
          >
            {teamInitials(team.name)}
          </span>
          <div className="flex flex-col gap-1">
            <h2 className="n-h3 text-text-primary">{team.name}</h2>
            <p className="n-label-regular text-text-muted">
              Created by {creatorFirstName} · {timeAgo(team.createdAt)}
            </p>
            {team.description && (
              <p className="mt-1 n-p3 text-text-secondary">{team.description}</p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={onRename} className={BTN_XS_SECONDARY}>
            <Pencil size={12} className="mr-1" />
            Rename
          </button>
          <button type="button" onClick={onDelete} className={BTN_XS_DANGER}>
            <Trash2 size={12} className="mr-1" />
            Delete
          </button>
        </div>
      </div>

      {/* Members */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">
          Members · {members.length}
          {pendingInvites.length > 0 && ` · ${pendingInvites.length} invited`}
        </h3>
        <div className="flex items-center gap-2">
          {members.length > 6 && (
            <div className="relative">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted"
              />
              <input
                value={memberQuery}
                onChange={(e) => setMemberQuery(e.target.value)}
                placeholder="Search members…"
                className="w-48 rounded-xl border border-white/10 bg-white/5 py-1.5 pl-8 pr-3 n-label-medium text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
              />
            </div>
          )}
          <button type="button" onClick={onAddMembers} className={BTN_XS_SECONDARY}>
            <UserPlus size={12} className="mr-1" />
            Add members
          </button>
        </div>
      </div>

      {members.length === 0 && pendingInvites.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] py-10 text-center">
          <p className="n-p3 text-text-secondary">No members on this team yet.</p>
          <p className="n-label-regular mt-1 text-text-muted">Use “Add members” to staff it.</p>
        </div>
      ) : visibleMembers.length === 0 && pendingInvites.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] py-10 text-center">
          <p className="n-p3 text-text-secondary">No members match “{memberQuery}”.</p>
        </div>
      ) : (
        <ul className="flex max-h-[520px] flex-col gap-2 overflow-y-auto pr-1">
          {visibleMembers.map((m) => {
            // Other teams this person sits on (many-to-many) — shown as "also on" chips.
            const otherTeams = allTeams.filter(
              (t) => t.id !== team.id && t.memberIds.includes(m.id),
            );
            return (
              <li
                key={m.id}
                className="flex flex-col gap-3 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectMember(m.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectMember(m.id);
                    }
                  }}
                  className="-m-1 flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg p-1 transition-colors hover:bg-white/5"
                >
                  <Avatar member={m} size={36} ringColor={STATUS_META[m.status].color} />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate n-p3-medium text-text-primary">{m.name}</span>
                    <span className="truncate n-label-regular text-text-muted">{m.email}</span>
                    {otherTeams.length > 0 && (
                      <span className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="n-label-regular text-text-dim">also on</span>
                        {otherTeams.map((t) => {
                          const c = teamColor(t);
                          return (
                            <button
                              key={t.id}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectTeam(t.id);
                              }}
                              title={`Go to ${t.name}`}
                              className="rounded-full border px-2 py-0.5 n-label-regular transition-colors hover:brightness-125"
                              style={{ backgroundColor: withAlpha(c, 0.12), borderColor: withAlpha(c, 0.2), color: c }}
                            >
                              {t.name}
                            </button>
                          );
                        })}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2 self-end sm:self-auto">
                  {/* Per-team role — this is where Manager/Member is set (the
                      Roles page handles only the platform admin ⇄ user role). */}
                  <Select
                    value={roleOf(m.id)}
                    onChange={(v) => onSetRole(m.id, v as TeamRole)}
                    ariaLabel={`Role for ${m.name} on ${team.name}`}
                    options={[
                      { value: 'manager', label: 'Manager' },
                      { value: 'member', label: 'Member' },
                    ]}
                    triggerClassName={
                      // Managers get a purple trigger so their role reads at a
                      // glance in the list; members stay neutral.
                      roleOf(m.id) === 'manager'
                        ? 'rounded-full border border-primary-border bg-primary-bg py-1.5 pl-3 pr-8 n-label-medium text-primary-light'
                        : 'rounded-full border border-white/10 bg-white/5 py-1.5 pl-3 pr-8 n-label-medium text-text-secondary'
                    }
                  />
                  {/* A bin, not an X — an X reads as "dismiss", and this takes
                      them off the team. Arms the confirmation; removes nothing. */}
                  <button
                    type="button"
                    onClick={() => onRemoveMember(m)}
                    aria-label={`Remove ${m.name} from ${team.name}`}
                    title={`Remove ${m.name} from ${team.name}`}
                    className="grid h-8 w-8 place-items-center rounded-lg text-text-muted transition-colors hover:bg-error-bg hover:text-error"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </li>
            );
          })}
          {pendingInvites.map((inv) => (
            <li
              key={inv.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-3 py-2.5"
            >
              <div className="flex min-w-0 items-center gap-3">
                <UserAvatar name={nameFromEmail(inv.email)} size={36} />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate n-p3-medium text-text-primary">
                    {nameFromEmail(inv.email)}
                  </span>
                  <span className="truncate n-label-regular text-text-muted">{inv.email}</span>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span
                  className="rounded-full border px-2 py-0.5 n-label-regular"
                  style={{
                    color: '#E0A83E',
                    backgroundColor: 'rgba(224, 168, 62, 0.1)',
                    borderColor: 'rgba(224, 168, 62, 0.2)',
                  }}
                  title={`Invited ${timeAgo(inv.createdAt)} · expires ${new Date(inv.expiresAt).toLocaleDateString()}`}
                >
                  Invite pending
                </span>
                <button
                  type="button"
                  onClick={() => onRevokeInvite(inv)}
                  disabled={revokingInviteId !== null}
                  aria-label={`Revoke invitation to ${inv.email}`}
                  title="Revoke invitation"
                  className="grid h-8 w-8 place-items-center rounded-lg text-text-muted transition-colors hover:bg-error-bg hover:text-error disabled:opacity-60"
                >
                  {revokingInviteId === inv.id ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <X size={15} />
                  )}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

/* ------------------------------------------------------------- Team form --- */

interface TeamFormModalProps {
  title: string;
  submitLabel: string;
  initialName?: string;
  initialDescription?: string;
  /** Show a member picker so people can be added while the team is created. */
  withMembers?: boolean;
  onClose: () => void;
  /** Awaited — the modal shows a spinner on the submit button until it settles. */
  onSubmit: (name: string, description: string, memberIds: string[]) => void | Promise<void>;
}

const NO_EXCLUDE: ReadonlySet<string> = new Set();

const TeamFormModal: React.FC<TeamFormModalProps> = ({
  title,
  submitLabel,
  initialName = '',
  initialDescription = '',
  withMembers = false,
  onClose,
  onSubmit,
}) => {
  const dispatch = useAppDispatch();
  const toast = useToast();
  const roster = useAppSelector(selectRoster);
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const togglePick = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const handleInvite = async (email: string) => {
    const norm = email.trim().toLowerCase();
    const existing = roster.find((m) => m.email.toLowerCase() === norm);
    if (existing) {
      setPicked((prev) => new Set(prev).add(existing.id));
      return;
    }
    try {
      // A real org invitation — the team doesn't exist yet to carry on it, so
      // they're added to the team by hand once they accept.
      const res = await dispatch(inviteMember(norm)).unwrap();
      if (res.invited.length > 0) {
        toast.success(`Invitation sent to ${norm} — add them to the team once they accept`);
      } else if (res.skipped.length > 0) {
        toast.info(res.skipped[0].reason);
      } else if (res.failed.length > 0) {
        toast.error(res.failed[0].reason);
      }
    } catch {
      /* admin-only / seat limit — surfaced via the page error banner */
    }
  };

  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      // onSubmit awaits the API call — the modal owns the button's spinner.
      await onSubmit(name, description, [...picked]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div>
          <label htmlFor="team-name" className="n-label mb-2 block text-text-dim">
            Team name
          </label>
          <input
            id="team-name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Napp Team"
            className="w-full rounded-2xl border border-white/10 bg-white/5 px-4 py-3 n-p3 text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
          />
        </div>
        <div>
          <label htmlFor="team-desc" className="n-label mb-2 block text-text-dim">
            Description <span className="text-text-muted">(optional)</span>
          </label>
          <textarea
            id="team-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            placeholder="What does this team own?"
            className="w-full resize-none rounded-2xl border border-white/10 bg-white/5 px-4 py-3 n-p3 text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
          />
        </div>

        {withMembers && (
          <div>
            <label className="n-label mb-2 block text-text-dim">
              Members <span className="text-text-muted">(optional · {picked.size} selected)</span>
            </label>
            <MemberMultiSelect
              roster={roster}
              excludeIds={NO_EXCLUDE}
              picked={picked}
              onToggle={togglePick}
              onInvite={handleInvite}
            />
          </div>
        )}

        <div className="mt-1 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={BTN_SECONDARY}>
            Cancel
          </button>
          <button type="submit" disabled={!name.trim() || busy} className={BTN_PRIMARY}>
            {busy && <Loader2 size={15} className="mr-2 animate-spin" />}
            {busy ? 'Saving…' : submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
};

/* ----------------------------------------------------------- Add members --- */

interface AddMembersModalProps {
  team: Team;
  onClose: () => void;
  /** Awaited — the confirm button shows a spinner until it settles. */
  onConfirm: (memberIds: string[]) => void | Promise<void>;
  /** An org invitation went out — the page refreshes its pending-invite rows. */
  onInvited?: () => void;
}

const AddMembersModal: React.FC<AddMembersModalProps> = ({ team, onClose, onConfirm, onInvited }) => {
  const dispatch = useAppDispatch();
  const toast = useToast();
  const roster = useAppSelector(selectRoster);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    if (picked.size === 0 || busy) return;
    setBusy(true);
    try {
      await onConfirm([...picked]);
    } finally {
      setBusy(false);
    }
  };

  // Only people not already on this team (they may still be on other teams).
  const excludeIds = useMemo(() => new Set(team.memberIds), [team.memberIds]);

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  // Invite-by-email (works for team managers too). An active org member lands
  // on the team instantly; anyone else gets a real emailed invitation carrying
  // the team and shows as a pending row until they accept.
  const handleInvite = async (email: string) => {
    const norm = email.trim().toLowerCase();
    const existing = roster.find((m) => m.email.toLowerCase() === norm);
    if (existing && team.memberIds.includes(existing.id)) return; // already on it
    try {
      const res = await dispatch(inviteToTeam({ teamId: team.id, email: norm })).unwrap();
      if (res.status === 'added') {
        toast.success(`${norm} added to ${team.name}`);
      } else if (res.status === 'invited') {
        toast.success(`Invitation sent to ${norm} — they join ${team.name} when they accept`);
        onInvited?.();
      } else {
        toast.info(res.reason);
      }
    } catch {
      /* deactivated / permission / seat limit — surfaced via the page error banner */
    }
  };

  return (
    <Modal title={`Add members to ${team.name}`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <MemberMultiSelect
          roster={roster}
          excludeIds={excludeIds}
          picked={picked}
          onToggle={toggle}
          onInvite={handleInvite}
          emptyLabel="Everyone is already on this team."
        />

        <div className="mt-1 flex items-center justify-between">
          <span className="n-label-regular text-text-muted">{picked.size} selected</span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className={BTN_SECONDARY}>
              Cancel
            </button>
            <button
              type="button"
              disabled={picked.size === 0 || busy}
              onClick={confirm}
              className={BTN_PRIMARY}
            >
              {busy && <Loader2 size={15} className="mr-2 animate-spin" />}
              {busy ? 'Adding…' : `Add ${picked.size > 0 ? picked.size : ''}`}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

/* ---------------------------------------------------- Member multi-select --- */

interface MemberMultiSelectProps {
  /** Full assignable roster (mock + invited). */
  roster: TeamMember[];
  /** Members to hide from the list (e.g. already on the team). */
  excludeIds: ReadonlySet<string>;
  picked: Set<string>;
  onToggle: (id: string) => void;
  /** Invite by email — omit to hide the invite row. */
  onInvite?: (email: string) => void;
  /** Message when nobody is available and there's no active search. */
  emptyLabel?: string;
}

/** Searchable, checkbox-style roster picker + invite-by-email. Shared by create + add-members. */
const MemberMultiSelect: React.FC<MemberMultiSelectProps> = ({
  roster,
  excludeIds,
  picked,
  onToggle,
  onInvite,
  emptyLabel = 'No one available.',
}) => {
  const [query, setQuery] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteError, setInviteError] = useState<string | null>(null);

  const assignable = useMemo(() => {
    const q = query.trim().toLowerCase();
    return roster
      .filter((m) => !excludeIds.has(m.id))
      .filter(
        (m) =>
          !q ||
          m.name.toLowerCase().includes(q) ||
          m.role.toLowerCase().includes(q) ||
          m.email.toLowerCase().includes(q),
      );
  }, [roster, excludeIds, query]);

  const allVisiblePicked = assignable.length > 0 && assignable.every((m) => picked.has(m.id));

  const toggleAll = () => {
    if (allVisiblePicked) {
      assignable.forEach((m) => picked.has(m.id) && onToggle(m.id));
    } else {
      assignable.forEach((m) => !picked.has(m.id) && onToggle(m.id));
    }
  };

  const submitInvite = () => {
    const email = inviteEmail.trim().toLowerCase();
    if (!email) return;
    if (!emailIsValid(email)) {
      setInviteError('Enter a valid email address.');
      return;
    }
    onInvite?.(email);
    setInviteEmail('');
    setInviteError(null);
    setQuery('');
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Invite by email */}
      {onInvite && (
        <div className="flex flex-col gap-1.5">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Mail
                size={16}
                className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-text-muted"
              />
              <input
                type="email"
                value={inviteEmail}
                onChange={(e) => {
                  setInviteEmail(e.target.value);
                  if (inviteError) setInviteError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    submitInvite();
                  }
                }}
                placeholder="name@company.com"
                aria-label="Invite by email"
                className="w-full rounded-2xl border border-white/10 bg-white/5 py-3 pl-10 pr-4 n-p3 text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={submitInvite}
              disabled={!inviteEmail.trim()}
              className={`${BTN_SECONDARY} shrink-0`}
            >
              Invite
            </button>
          </div>
          {inviteError && <p className="n-label-medium text-error">{inviteError}</p>}
        </div>
      )}

      {/* Divider */}
      {onInvite && (
        <div className="flex items-center gap-3">
          <span className="h-px flex-1 bg-white/10" />
          <span className="n-label-regular text-text-muted">or pick existing</span>
          <span className="h-px flex-1 bg-white/10" />
        </div>
      )}

      {/* Search */}
      <div className="relative">
        <Search
          size={16}
          className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-text-muted"
        />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search people…"
          aria-label="Search people to add"
          className="w-full rounded-2xl border border-white/10 bg-white/5 py-3 pl-10 pr-4 n-p3 text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
        />
      </div>

      {/* Count + select all */}
      {assignable.length > 0 && (
        <div className="flex items-center justify-between px-0.5">
          <span className="n-label-regular text-text-muted">
            {assignable.length} {assignable.length === 1 ? 'person' : 'people'}
          </span>
          <button
            type="button"
            onClick={toggleAll}
            className="n-label-medium text-primary-light hover:underline"
          >
            {allVisiblePicked ? 'Clear all' : 'Select all'}
          </button>
        </div>
      )}

      {/* People list */}
      <ul className="flex max-h-[36vh] flex-col gap-1.5 overflow-y-auto pr-1">
        {assignable.length > 0 ? (
          assignable.map((m) => {
            const isPicked = picked.has(m.id);
            return (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => onToggle(m.id)}
                  className={clsx(
                    'flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-colors',
                    isPicked
                      ? 'border-primary-border bg-primary-bg'
                      : 'border-white/[0.06] bg-white/[0.03] hover:bg-white/5',
                  )}
                >
                  <span className="flex items-center gap-3">
                    <Avatar member={m} size={36} />
                    <span className="flex flex-col gap-0.5">
                      <span className="n-p3-medium text-text-primary">{m.name}</span>
                      <span className="n-label-regular text-text-muted">{m.email}</span>
                    </span>
                  </span>
                  <span
                    className={clsx(
                      'grid h-5 w-5 shrink-0 place-items-center rounded-md border transition-colors',
                      isPicked
                        ? 'border-primary-border bg-primary-bg text-primary-light'
                        : 'border-white/15 text-transparent',
                    )}
                  >
                    <Check size={13} strokeWidth={3} />
                  </span>
                </button>
              </li>
            );
          })
        ) : (
          <li className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] py-8 text-center n-p3 text-text-secondary">
            {query ? 'No one matches that search.' : emptyLabel}
          </li>
        )}
      </ul>
    </div>
  );
};

/* ----------------------------------------------------------------- Modal --- */

interface ModalProps {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}

/** Lightweight themed modal — dimmed backdrop + elevated card. */
const Modal: React.FC<ModalProps> = ({ title, onClose, children }) => (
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

export default Teams;
