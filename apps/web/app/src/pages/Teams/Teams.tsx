import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Upload } from 'lucide-react';
import {
  TeamsPage,
  type TeamsDataSource,
  type TeamsPageMember,
  type TeamsPageTeam,
} from '@ropeteam/ui';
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
import { STATUS_META } from '@components/Dashboard';
import { useToast } from '@components/Feedback/ToastProvider';
import { JoinRequestsPanel } from '@components/Teams/JoinRequestsPanel';
import { ClimbFloors } from '@components/Teams/ClimbFloors';
import { invitesApi, type ApiPendingInvite } from '@services/api';

/* Shared button recipes — the same token classes the Settings/Tasks pages use. */
const BTN_PRIMARY =
  'inline-flex h-11 items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-70';
const BTN_SECONDARY =
  'inline-flex h-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-70';

/**
 * Admin Teams — the shared @ropeteam/ui page on this app's data. This wrapper
 * owns the store reads, the HTTP data source and router navigation; the
 * master–detail, modals and confirmations live in the package. Web-only
 * capabilities (org invites, join requests, roster import) ride in via the
 * invite methods and slots.
 */
export const Teams: React.FC = () => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const toast = useToast();
  const teams = useAppSelector(selectTeams);
  const roster = useAppSelector(selectRoster);
  const error = useAppSelector(selectTeamsError);
  const isAdmin = useAppSelector(selectIsAdmin);

  // Hydrate from the API on entry (idempotent — cheap refetch keeps it fresh).
  useEffect(() => {
    dispatch(fetchTeams());
    dispatch(fetchRoster());
  }, [dispatch]);

  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);

  // Outstanding org invitations (admin-only read) — the ones carrying a teamId
  // render as pending rows on that team's card until they're accepted.
  const [orgInvites, setOrgInvites] = useState<ApiPendingInvite[]>([]);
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

  const people = useMemo<TeamsPageMember[]>(
    () =>
      roster.map((m) => ({
        id: m.id,
        name: m.name,
        email: m.email,
        avatarUrl: m.avatarUrl,
        role: m.role,
        invited: m.invited,
        statusColor: STATUS_META[m.status].color,
      })),
    [roster],
  );

  const source = useMemo<TeamsDataSource>(
    () => ({
      createTeam: async (name, description, memberIds) => {
        const created = await dispatch(createTeam({ name, description, memberIds })).unwrap();
        return { id: created.id };
      },
      renameTeam: (id, name, description) =>
        dispatch(renameTeam({ id, name, description })).unwrap(),
      deleteTeam: (id) => dispatch(deleteTeam(id)).unwrap(),
      assignMembers: (teamId, memberIds) =>
        dispatch(assignMembers({ teamId, memberIds })).unwrap(),
      unassignMember: (teamId, memberId) =>
        dispatch(unassignMember({ teamId, memberId })).unwrap(),
      setMemberRole: (teamId, userId, role) =>
        dispatch(setMemberRole({ teamId, userId, role })).unwrap(),
      inviteMember: (email) => dispatch(inviteMember(email)).unwrap(),
      inviteToTeam: async (teamId, email) => {
        const res = await dispatch(inviteToTeam({ teamId, email })).unwrap();
        if (res.status === 'invited') refreshInvites();
        return res;
      },
    }),
    [dispatch, refreshInvites],
  );

  const header = (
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
          <button type="button" onClick={() => setShowImport(true)} className={BTN_SECONDARY}>
            <Upload size={16} className="mr-2" />
            Import roster
          </button>
        )}
        <button type="button" onClick={() => setShowCreate(true)} className={BTN_PRIMARY}>
          <Plus size={16} className="mr-2" />
          Create team
        </button>
      </div>
    </div>
  );

  return (
    <>
      <TeamsPage
        teams={teams as TeamsPageTeam[]}
        roster={people}
        source={source}
        header={header}
        error={error}
        onDismissError={() => dispatch(clearTeamsError())}
        joinRequestsSlot={<JoinRequestsPanel />}
        climbSlot={<ClimbFloors />}
        pendingInvites={orgInvites}
        onRevokeInvite={async (inv) => {
          try {
            await invitesApi.revoke(inv.id);
            toast.success(`Invitation to ${inv.email} revoked`);
            refreshInvites();
          } catch {
            toast.error('Could not revoke the invitation.');
          }
        }}
        createOpen={showCreate}
        onCreateClose={() => setShowCreate(false)}
        // "View person" — their analytics page (story mode etc.), the same
        // destination the Climb nodes navigate to.
        onOpenMember={(memberId, ctx) =>
          navigate(`/analytics/${memberId}`, {
            state: { name: ctx.member?.name, team: ctx.team?.name },
          })
        }
        notify={(kind, text) => toast[kind](text)}
      />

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
    </>
  );
};

export default Teams;
