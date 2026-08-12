import React, { useEffect, useMemo, useState } from 'react';
import { PersonAvatar } from '../overview/avatar.js';
import {
  AvatarStack,
  BTN_PRIMARY,
  BTN_SECONDARY,
  BTN_XS_DANGER,
  BTN_XS_SECONDARY,
  Modal,
  RoleSelect,
  StatVitalCard,
  emailIsValid,
  mix,
  teamColor,
  teamInitials,
} from './bits.js';
import {
  AlertTriangleIcon,
  CheckIcon,
  MailIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SpinnerIcon,
  TrashIcon,
  UserCheckIcon,
  UserPlusIcon,
  UsersIcon,
  XIcon,
} from './icons.js';
import {
  teamsTimeAgo,
  type TeamsDataSource,
  type TeamsNotify,
  type TeamsPageMember,
  type TeamsPageTeam,
  type TeamsPendingInvite,
  type TeamsRole,
} from './types.js';

const AMBER = '#E0A83E';
const PRIMARY = 'var(--color-primary, #ececec)';

export interface TeamsPageProps {
  teams: TeamsPageTeam[];
  roster: TeamsPageMember[];
  /** Every write goes through here — HTTP on the web, tokenAPI on the desktop. */
  source: TeamsDataSource;
  /** The app's own header row (title block + its create/import buttons). */
  header?: React.ReactNode;
  /** Teams read still in flight — shown in place of the master–detail. */
  loading?: boolean;
  loadingSlot?: React.ReactNode;
  /** External error (a failed read, the web's slice banner) — merged with the
   *  page's own mutation errors into one banner. */
  error?: string | null;
  onDismissError?: () => void;
  /** Web-only "request to join" approvals panel. */
  joinRequestsSlot?: React.ReactNode;
  /** Each app's climb-stage section. */
  climbSlot?: React.ReactNode;
  /** Outstanding org invitations — rows on the carrying team until accepted.
   *  Omit when the app can't read them (the desktop, non-admin viewers). */
  pendingInvites?: TeamsPendingInvite[];
  onRevokeInvite?: (invite: TeamsPendingInvite) => void | Promise<void>;
  /** Per-team permission judgment — both default to allowed (the web's page
   *  is admin-facing); the desktop passes its role checks. */
  canManageTeam?: (team: TeamsPageTeam) => boolean;
  canDeleteTeam?: (team: TeamsPageTeam) => boolean;
  canCreate?: boolean;
  /** Teams carry a description field (the desktop's store doesn't). */
  supportsDescription?: boolean;
  /** Wrapper header buttons open the create modal through this. */
  createOpen?: boolean;
  onCreateClose?: () => void;
  onOpenMember: (
    memberId: string,
    ctx: { member?: TeamsPageMember; team?: TeamsPageTeam },
  ) => void;
  notify?: TeamsNotify;
}

/**
 * The Teams roster page — one page for the whole team lifecycle: create a
 * team, rename/delete it, assign/remove members, set per-team roles.
 * Master–detail: pick a team on the left, manage it on the right. Shared by
 * both apps; each injects its data door and app-only panels via slots.
 */
export const TeamsPage: React.FC<TeamsPageProps> = ({
  teams,
  roster,
  source,
  header,
  loading = false,
  loadingSlot,
  error: externalError = null,
  onDismissError,
  joinRequestsSlot,
  climbSlot,
  pendingInvites,
  onRevokeInvite,
  canManageTeam = () => true,
  canDeleteTeam = () => true,
  canCreate = true,
  supportsDescription = true,
  createOpen = false,
  onCreateClose,
  onOpenMember,
  notify,
}) => {
  const membersById = useMemo(
    () => new Map(roster.map((m) => [m.id, m])),
    [roster],
  );

  // Summary-strip numbers (many-to-many, so "people assigned" is a unique count).
  const assignedIds = useMemo(() => new Set(teams.flatMap((t) => t.memberIds)), [teams]);
  const invitedCount = useMemo(
    () => [...assignedIds].filter((id) => membersById.get(id)?.invited).length,
    [assignedIds, membersById],
  );
  const sizeSpark = teams.map((t) => t.memberIds.length);
  const inviteSpark = teams.map(
    (t) => t.memberIds.filter((id) => membersById.get(id)?.invited).length,
  );
  const spark = (a: number[]) => (a.length ? a : [0]);

  const [selectedId, setSelectedId] = useState<string | null>(teams[0]?.id ?? null);
  const [teamQuery, setTeamQuery] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [showRename, setShowRename] = useState(false);
  const [showAddMembers, setShowAddMembers] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState<TeamsPageMember | null>(null);
  const [revokingInvite, setRevokingInvite] = useState<string | null>(null);
  // One error surface for every mutation; merged with whatever the wrapper reads.
  const [localError, setLocalError] = useState<string | null>(null);
  // A destructive request is in flight — disables the confirm button, which is
  // what stops a double-click from dispatching the same delete twice.
  const [busy, setBusy] = useState(false);

  const error = localError ?? externalError;
  const createIsOpen = showCreate || createOpen;
  const closeCreate = () => {
    setShowCreate(false);
    onCreateClose?.();
  };

  const selected = teams.find((t) => t.id === selectedId) ?? null;
  const manage = selected ? canManageTeam(selected) : false;

  // Teams arrive async — once they land (or the selected one is deleted
  // elsewhere), settle the master–detail selection on the first team.
  useEffect(() => {
    if (!selected && teams.length > 0) setSelectedId(teams[0].id);
  }, [selected, teams]);

  const visibleTeams = useMemo(() => {
    const q = teamQuery.trim().toLowerCase();
    return q ? teams.filter((t) => t.name.toLowerCase().includes(q)) : teams;
  }, [teams, teamQuery]);

  // Sources throw with a human message; when they don't (the web's thunks put
  // theirs in the slice), stay quiet and let the external banner speak.
  const fail = (e: unknown) => {
    const msg = typeof e === 'string' ? e : e instanceof Error ? e.message : null;
    setLocalError(msg);
  };

  const handleCreate = async (name: string, description: string, memberIds: string[]) => {
    setLocalError(null);
    try {
      const created = await source.createTeam(name, description, memberIds);
      if (created?.id) setSelectedId(created.id);
      closeCreate();
      notify?.('success', `${name} created`);
    } catch (e) {
      // Banner carries the message; the modal stays open.
      fail(e);
    }
  };

  const handleDelete = async (id: string) => {
    const name = teams.find((t) => t.id === id)?.name;
    setBusy(true);
    setLocalError(null);
    try {
      await source.deleteTeam(id);
      if (selectedId === id) {
        const remaining = teams.filter((t) => t.id !== id);
        setSelectedId(remaining[0]?.id ?? null);
      }
      notify?.('success', name ? `${name} deleted` : 'Team deleted');
      setShowDelete(false);
    } catch (e) {
      // The dialog stays open: closing it on a failure reads as "done",
      // and the team is still there.
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const revokeInvite = async (inv: TeamsPendingInvite) => {
    if (!onRevokeInvite) return;
    setRevokingInvite(inv.id);
    try {
      await onRevokeInvite(inv);
    } finally {
      setRevokingInvite(null);
    }
  };

  return (
    <div className="rt-teams flex flex-col gap-6">
      {header}

      {/* Server error banner (create conflicts, permission errors, …) */}
      {error && (
        <div className="flex items-center justify-between rounded-xl border border-error-border bg-error-bg px-4 py-3">
          <span className="flex items-center gap-2 n-p3 text-error">
            <AlertTriangleIcon size={15} />
            {error}
          </span>
          <button
            type="button"
            onClick={() => {
              setLocalError(null);
              onDismissError?.();
            }}
            aria-label="Dismiss error"
            className="grid h-7 w-7 place-items-center rounded-lg text-error transition-colors hover:bg-white/5"
          >
            <XIcon size={15} />
          </button>
        </div>
      )}

      {/* Summary strip — mirrors the Overview stat cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatVitalCard
          icon={<UsersIcon size={16} />}
          label="Teams"
          value={teams.length}
          caption="across your org"
          accent={PRIMARY}
          accentBg="var(--color-primary-bg)"
          accentBorder="var(--color-primary-border)"
          sparkline={spark(sizeSpark)}
        />
        <StatVitalCard
          icon={<UserCheckIcon size={16} />}
          label="People assigned"
          value={assignedIds.size}
          caption="unique members staffed"
          accent={PRIMARY}
          accentBg="var(--color-primary-bg)"
          accentBorder="var(--color-primary-border)"
          sparkline={spark(sizeSpark)}
        />
        <StatVitalCard
          icon={<MailIcon size={16} />}
          label="Yet to sign in"
          value={invitedCount}
          caption={invitedCount > 0 ? 'assigned, not signed in yet' : 'everyone has signed in'}
          accent={AMBER}
          accentBg={mix(AMBER, 10)}
          accentBorder={mix(AMBER, 20)}
          sparkline={spark(inviteSpark)}
        />
      </div>

      {joinRequestsSlot}
      {climbSlot}

      {loading ? (
        loadingSlot ?? null
      ) : teams.length === 0 ? (
        /* First-run empty state */
        <div className="grid place-items-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] py-20 text-center">
          <div>
            <UsersIcon size={30} className="mx-auto mb-3 text-text-muted" />
            <p className="n-p2 text-text-primary">No teams yet.</p>
            <p className="n-p3 mt-1 text-text-secondary">
              Create your first team to start assigning people.
            </p>
            {canCreate && (
              <button
                type="button"
                onClick={() => setShowCreate(true)}
                className={`${BTN_PRIMARY} mt-5`}
              >
                <PlusIcon size={16} className="mr-2" />
                Create team
              </button>
            )}
          </div>
        </div>
      ) : (
        /* Master–detail */
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Left: team list */}
          <div className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-white/5 p-3 lg:col-span-1">
            <div className="relative mb-1">
              <SearchIcon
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
                const members = team.memberIds
                  .map((id) => membersById.get(id))
                  .filter(Boolean) as TeamsPageMember[];
                return (
                  <button
                    key={team.id}
                    type="button"
                    onClick={() => setSelectedId(team.id)}
                    className={`flex items-center gap-3 rounded-xl border px-3 py-3 text-left transition-colors ${
                      isActive
                        ? 'border-primary-border bg-primary-bg'
                        : 'border-transparent hover:bg-white/5'
                    }`}
                  >
                    <span
                      className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border n-label-semibold"
                      style={{ backgroundColor: mix(color, 12), borderColor: mix(color, 20), color }}
                    >
                      {teamInitials(team.name)}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span
                        className={`truncate n-p3-medium ${isActive ? 'text-primary-light' : 'text-text-primary'}`}
                      >
                        {team.name}
                      </span>
                      <span className="n-label-regular text-text-muted">
                        {team.memberIds.length} {team.memberIds.length === 1 ? 'member' : 'members'}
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
                canManage={manage}
                canDelete={canDeleteTeam(selected)}
                showDescription={supportsDescription}
                pendingInvites={(pendingInvites ?? []).filter((i) => i.teamId === selected.id)}
                revokingInviteId={revokingInvite}
                onRevokeInvite={onRevokeInvite ? revokeInvite : undefined}
                onSelectTeam={setSelectedId}
                onSelectMember={(id) =>
                  onOpenMember(id, { member: membersById.get(id), team: selected })
                }
                onRename={() => setShowRename(true)}
                onDelete={() => setShowDelete(true)}
                onAddMembers={() => setShowAddMembers(true)}
                onRemoveMember={setPendingRemoval}
                onSetRole={async (userId, role) => {
                  setLocalError(null);
                  try {
                    await source.setMemberRole(selected.id, userId, role);
                  } catch (e) {
                    fail(e);
                  }
                }}
              />
            ) : (
              <div className="grid h-full min-h-[240px] place-items-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] p-8 text-center">
                <div>
                  <UsersIcon size={28} className="mx-auto mb-3 text-text-muted" />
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

      {createIsOpen && (
        <TeamFormModal
          title="Create team"
          submitLabel="Create team"
          withMembers
          withDescription={supportsDescription}
          roster={roster}
          onInvite={
            source.inviteMember
              ? async (email) => {
                  try {
                    const res = await source.inviteMember!(email);
                    if (res.invited.length > 0) {
                      notify?.('success', `Invitation sent to ${email} — add them to the team once they accept`);
                    } else if (res.skipped.length > 0) {
                      notify?.('info', res.skipped[0].reason);
                    } else if (res.failed.length > 0) {
                      notify?.('error', res.failed[0].reason);
                    }
                  } catch (e) {
                    fail(e);
                  }
                }
              : undefined
          }
          onClose={closeCreate}
          onSubmit={handleCreate}
        />
      )}

      {showRename && selected && (
        <TeamFormModal
          title="Rename team"
          submitLabel="Save changes"
          initialName={selected.name}
          initialDescription={selected.description ?? ''}
          withDescription={supportsDescription}
          roster={roster}
          onClose={() => setShowRename(false)}
          onSubmit={async (name, description) => {
            setLocalError(null);
            try {
              await source.renameTeam(selected.id, name, description);
              setShowRename(false);
              notify?.('success', 'Team updated');
            } catch (e) {
              fail(e);
            }
          }}
        />
      )}

      {showAddMembers && selected && (
        <AddMembersModal
          team={selected}
          roster={roster}
          onInvite={
            source.inviteToTeam
              ? async (email) => {
                  const existing = roster.find((m) => m.email.toLowerCase() === email);
                  if (existing && selected.memberIds.includes(existing.id)) return;
                  try {
                    const res = await source.inviteToTeam!(selected.id, email);
                    if (res.status === 'added') {
                      notify?.('success', `${email} added to ${selected.name}`);
                    } else if (res.status === 'invited') {
                      notify?.('success', `Invitation sent to ${email} — they join ${selected.name} when they accept`);
                    } else if (res.reason) {
                      notify?.('info', res.reason);
                    }
                  } catch (e) {
                    fail(e);
                  }
                }
              : undefined
          }
          onClose={() => setShowAddMembers(false)}
          onConfirm={async (memberIds) => {
            setLocalError(null);
            try {
              await source.assignMembers(selected.id, memberIds);
              setShowAddMembers(false);
              notify?.('success', `${memberIds.length} ${memberIds.length === 1 ? 'person' : 'people'} added`);
            } catch (e) {
              fail(e);
            }
          }}
        />
      )}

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

      {pendingRemoval && selected && (
        <ConfirmDialog
          title="Remove member"
          message={
            <>
              Remove <span className="n-p3-medium text-text-primary">{pendingRemoval.name}</span>{' '}
              from <span className="n-p3-medium text-text-primary">{selected.name}</span>? They
              stay on the roster and on any other teams.
            </>
          }
          confirmLabel="Remove member"
          busyLabel="Removing…"
          busy={busy}
          onClose={() => setPendingRemoval(null)}
          onConfirm={async () => {
            setBusy(true);
            setLocalError(null);
            try {
              // Await the server — announcing a removal that may never have
              // happened would have the banner and the toast disagreeing.
              await source.unassignMember(selected.id, pendingRemoval.id);
              notify?.('success', `${pendingRemoval.name} removed from ${selected.name}`);
              setPendingRemoval(null);
            } catch (e) {
              fail(e);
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
  team: TeamsPageTeam;
  allTeams: TeamsPageTeam[];
  membersById: Map<string, TeamsPageMember>;
  canManage: boolean;
  canDelete: boolean;
  showDescription: boolean;
  pendingInvites: TeamsPendingInvite[];
  revokingInviteId: string | null;
  onRevokeInvite?: (invite: TeamsPendingInvite) => void;
  onSelectTeam: (teamId: string) => void;
  onSelectMember: (memberId: string) => void;
  onRename: () => void;
  onDelete: () => void;
  onAddMembers: () => void;
  /** Arms the removal — the page confirms before anything is unassigned. */
  onRemoveMember: (member: TeamsPageMember) => void;
  onSetRole: (userId: string, role: TeamsRole) => void;
}

const nameFromEmail = (email: string) =>
  email
    .split('@')[0]
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ') || email;

const TeamDetail: React.FC<TeamDetailProps> = ({
  team,
  allTeams,
  membersById,
  canManage,
  canDelete,
  showDescription,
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
  const roleOf = (userId: string): TeamsRole =>
    ((team.members ?? []).find((mm) => mm.userId === userId)?.role ?? 'member') as TeamsRole;
  const members = team.memberIds
    .map((id) => membersById.get(id))
    .filter(Boolean) as TeamsPageMember[];
  const color = teamColor(team);
  // Creator comes back as a user id — resolve to a first name via the roster.
  const creatorFirstName = team.createdBy
    ? (membersById.get(team.createdBy)?.name.split(' ')[0] ?? 'admin')
    : null;

  const [memberQuery, setMemberQuery] = useState('');
  const visibleMembers = useMemo(() => {
    const q = memberQuery.trim().toLowerCase();
    const filtered = q
      ? members.filter(
          (m) => m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q),
        )
      : members;
    // Managers first — they run the team, so surface them at the top; then A–Z.
    const isMgr = (id: string) => roleOf(id) === 'manager';
    return [...filtered].sort(
      (a, b) => (isMgr(b.id) ? 1 : 0) - (isMgr(a.id) ? 1 : 0) || a.name.localeCompare(b.name),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [members, memberQuery, team.members]);

  return (
    <div className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
      {/* Header row */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span
            className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border n-h4"
            style={{ backgroundColor: mix(color, 12), borderColor: mix(color, 20), color }}
          >
            {teamInitials(team.name)}
          </span>
          <div className="flex flex-col gap-1">
            <h2 className="n-h3 text-text-primary">{team.name}</h2>
            {creatorFirstName && team.createdAt && (
              <p className="n-label-regular text-text-muted">
                Created by {creatorFirstName} · {teamsTimeAgo(team.createdAt)}
              </p>
            )}
            {showDescription && team.description && (
              <p className="mt-1 n-p3 text-text-secondary">{team.description}</p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {canManage && (
            <button type="button" onClick={onRename} className={BTN_XS_SECONDARY}>
              <PencilIcon size={12} className="mr-1" />
              Rename
            </button>
          )}
          {canDelete && (
            <button type="button" onClick={onDelete} className={BTN_XS_DANGER}>
              <TrashIcon size={12} className="mr-1" />
              Delete
            </button>
          )}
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
              <SearchIcon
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
          {canManage && (
            <button type="button" onClick={onAddMembers} className={BTN_XS_SECONDARY}>
              <UserPlusIcon size={12} className="mr-1" />
              Add members
            </button>
          )}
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
            // Other teams this person sits on (many-to-many) — "also on" chips.
            const otherTeams = allTeams.filter(
              (t) => t.id !== team.id && t.memberIds.includes(m.id),
            );
            const mgr = roleOf(m.id) === 'manager';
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
                  <PersonAvatar
                    name={m.name}
                    avatarUrl={m.avatarUrl ?? undefined}
                    size={36}
                    ringColor={m.statusColor}
                  />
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
                              style={{ backgroundColor: mix(c, 12), borderColor: mix(c, 20), color: c }}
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
                  {canManage ? (
                    <RoleSelect
                      value={roleOf(m.id)}
                      onChange={(v) => onSetRole(m.id, v as TeamsRole)}
                      ariaLabel={`Role for ${m.name} on ${team.name}`}
                      options={[
                        { value: 'manager', label: 'Manager' },
                        { value: 'member', label: 'Member' },
                      ]}
                      triggerClassName={
                        mgr
                          ? 'rounded-full border border-primary-border bg-primary-bg py-1.5 pl-3 pr-8 n-label-medium text-primary-light'
                          : 'rounded-full border border-white/10 bg-white/5 py-1.5 pl-3 pr-8 n-label-medium text-text-secondary'
                      }
                    />
                  ) : (
                    <span
                      className={`rounded-full border px-3 py-1.5 n-label-medium ${
                        mgr
                          ? 'border-primary-border bg-primary-bg text-primary-light'
                          : 'border-white/10 bg-white/5 text-text-secondary'
                      }`}
                    >
                      {mgr ? 'Manager' : 'Member'}
                    </span>
                  )}
                  {/* A bin, not an X — an X reads as "dismiss", and this takes
                      them off the team. Arms the confirmation; removes nothing. */}
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => onRemoveMember(m)}
                      aria-label={`Remove ${m.name} from ${team.name}`}
                      title={`Remove ${m.name} from ${team.name}`}
                      className="grid h-8 w-8 place-items-center rounded-lg text-text-muted transition-colors hover:bg-error-bg hover:text-error"
                    >
                      <TrashIcon size={15} />
                    </button>
                  )}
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
                <PersonAvatar name={nameFromEmail(inv.email)} size={36} />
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
                  style={{ color: AMBER, backgroundColor: mix(AMBER, 10), borderColor: mix(AMBER, 20) }}
                  title={`Invited ${teamsTimeAgo(inv.createdAt)}${inv.expiresAt ? ` · expires ${new Date(inv.expiresAt).toLocaleDateString()}` : ''}`}
                >
                  Invite pending
                </span>
                {onRevokeInvite && (
                  <button
                    type="button"
                    onClick={() => onRevokeInvite(inv)}
                    disabled={revokingInviteId !== null}
                    aria-label={`Revoke invitation to ${inv.email}`}
                    title="Revoke invitation"
                    className="grid h-8 w-8 place-items-center rounded-lg text-text-muted transition-colors hover:bg-error-bg hover:text-error disabled:opacity-60"
                  >
                    {revokingInviteId === inv.id ? <SpinnerIcon size={15} /> : <XIcon size={15} />}
                  </button>
                )}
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
  withDescription?: boolean;
  roster: TeamsPageMember[];
  /** Invite by email — omit to hide the invite row. */
  onInvite?: (email: string) => void | Promise<void>;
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
  withDescription = true,
  roster,
  onInvite,
  onClose,
  onSubmit,
}) => {
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const togglePick = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const handleInvite = onInvite
    ? async (email: string) => {
        const existing = roster.find((m) => m.email.toLowerCase() === email);
        if (existing) {
          setPicked((prev) => new Set(prev).add(existing.id));
          return;
        }
        await onInvite(email);
      }
    : undefined;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await onSubmit(name.trim(), description, [...picked]);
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
            placeholder="e.g. Platform Team"
            className="w-full rounded-2xl border border-white/10 bg-white/5 px-4 py-3 n-p3 text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
          />
        </div>
        {withDescription && (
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
        )}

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
            {busy && <SpinnerIcon size={15} className="mr-2" />}
            {busy ? 'Saving…' : submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
};

/* ----------------------------------------------------------- Add members --- */

interface AddMembersModalProps {
  team: TeamsPageTeam;
  roster: TeamsPageMember[];
  onInvite?: (email: string) => void | Promise<void>;
  onClose: () => void;
  /** Awaited — the confirm button shows a spinner until it settles. */
  onConfirm: (memberIds: string[]) => void | Promise<void>;
}

const AddMembersModal: React.FC<AddMembersModalProps> = ({
  team,
  roster,
  onInvite,
  onClose,
  onConfirm,
}) => {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  // Only people not already on this team (they may still be on other teams).
  const excludeIds = useMemo(() => new Set(team.memberIds), [team.memberIds]);

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const confirm = async () => {
    if (picked.size === 0 || busy) return;
    setBusy(true);
    try {
      await onConfirm([...picked]);
    } finally {
      setBusy(false);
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
          onInvite={onInvite}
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
              {busy && <SpinnerIcon size={15} className="mr-2" />}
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
  roster: TeamsPageMember[];
  /** Members to hide from the list (e.g. already on the team). */
  excludeIds: ReadonlySet<string>;
  picked: Set<string>;
  onToggle: (id: string) => void;
  /** Invite by email — omit to hide the invite row. */
  onInvite?: (email: string) => void | Promise<void>;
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
          (m.role ?? '').toLowerCase().includes(q) ||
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
    void onInvite?.(email);
    setInviteEmail('');
    setInviteError(null);
    setQuery('');
  };

  return (
    <div className="flex flex-col gap-3">
      {onInvite && (
        <div className="flex flex-col gap-1.5">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <MailIcon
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

      {onInvite && (
        <div className="flex items-center gap-3">
          <span className="h-px flex-1 bg-white/10" />
          <span className="n-label-regular text-text-muted">or pick existing</span>
          <span className="h-px flex-1 bg-white/10" />
        </div>
      )}

      <div className="relative">
        <SearchIcon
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

      <ul className="flex max-h-[36vh] flex-col gap-1.5 overflow-y-auto pr-1">
        {assignable.length > 0 ? (
          assignable.map((m) => {
            const isPicked = picked.has(m.id);
            return (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => onToggle(m.id)}
                  className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-colors ${
                    isPicked
                      ? 'border-primary-border bg-primary-bg'
                      : 'border-white/[0.06] bg-white/[0.03] hover:bg-white/5'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <PersonAvatar name={m.name} avatarUrl={m.avatarUrl ?? undefined} size={36} />
                    <span className="flex flex-col gap-0.5">
                      <span className="n-p3-medium text-text-primary">{m.name}</span>
                      <span className="n-label-regular text-text-muted">{m.email}</span>
                    </span>
                  </span>
                  <span
                    className={`grid h-5 w-5 shrink-0 place-items-center rounded-md border transition-colors ${
                      isPicked
                        ? 'border-primary-border bg-primary-bg text-primary-light'
                        : 'border-white/15 text-transparent'
                    }`}
                  >
                    <CheckIcon size={13} />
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

/* ----------------------------------------------------------------- Confirm --- */

interface ConfirmDialogProps {
  title: string;
  message: React.ReactNode;
  confirmLabel: string;
  busyLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** Destructive-action confirmation — the click arms, the dialog commits. */
const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  message,
  confirmLabel,
  busyLabel,
  busy = false,
  onConfirm,
  onClose,
}) => {
  // Escape cancels — the safe direction. Blocked mid-flight so a stray key
  // doesn't tear the dialog down while the request is still out.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  return (
    <Modal title={title} onClose={() => !busy && onClose()}>
      <div className="flex flex-col gap-4">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-error-border bg-error-bg text-error">
            <AlertTriangleIcon size={18} />
          </span>
          <p className="n-p3 text-text-secondary">{message}</p>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={BTN_SECONDARY}>
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="inline-flex h-11 items-center justify-center rounded-xl bg-error px-4 text-sm font-semibold text-white transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <TrashIcon size={15} className="mr-2" />
            {busy ? (busyLabel ?? 'Deleting…') : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
};
