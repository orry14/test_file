import React, { useEffect, useMemo, useState } from 'react';
import { Upload, UserPlus } from 'lucide-react';
import {
  RolesPage,
  type RolesDataSource,
  type RolesPageMember,
  type RolesTeamRole,
  type RolesTeamScope,
} from '@ropeteam/ui';
import { useAppDispatch, useAppSelector } from '@store/store';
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
import { orgsApi, usersApi } from '@services/api';
import { ImportRosterModal } from '@components/Teams/ImportRosterModal';
import { AddMemberModal } from '@components/Teams/AddMemberModal';

/**
 * Roles — the shared @ropeteam/ui page on this app's data. This wrapper owns
 * the store reads, the HTTP data source and the admin roster doors (Add /
 * Import modals are web-only capabilities); the list, per-team badges and
 * reporting-line panels live in the package.
 */
export const Roles: React.FC = () => {
  const dispatch = useAppDispatch();
  const me = useAppSelector(selectCurrentUser);
  // Reporting-line editing moved here from Overview; both need the org source.
  const org = useOrgSource();
  const isAdmin = useAppSelector(selectIsAdmin);
  const team = useAppSelector(selectSelectedTeam);
  const roster = useAppSelector(selectRoster);
  const error = useAppSelector(selectTeamsError);
  const allTeams = useAppSelector(selectTeams);

  // Org-level roster changes — adds people to the org, never to a team.
  const [showImport, setShowImport] = useState(false);
  const [showAdd, setShowAdd] = useState(false);

  useEffect(() => {
    dispatch(fetchTeams());
    dispatch(fetchRoster());
  }, [dispatch]);

  const people = useMemo<RolesPageMember[]>(
    () =>
      roster.map((m) => ({
        id: m.id,
        name: m.name,
        email: m.email,
        avatarUrl: m.avatarUrl,
        admin: m.role === 'Admin',
        invited: m.invited,
        hiddenFromPeers: m.hideFromPeers,
      })),
    [roster],
  );

  const teamScope = useMemo<RolesTeamScope | null>(
    () =>
      team
        ? {
            id: team.id,
            name: team.name,
            members: team.members.map((m) => ({ userId: m.userId, role: m.role as RolesTeamRole })),
          }
        : null,
    [team],
  );

  // Every write re-reads the roster: the page renders the saved rows, never an
  // optimistic guess a rejected write would have to walk back.
  const source = useMemo<RolesDataSource>(
    () => ({
      setPlatformRole: async (userId, role) => {
        // The per-org membership role is what authorization reads — the legacy
        // global user role the old call wrote was never consulted.
        await orgsApi.setMemberRole(userId, role);
        await dispatch(fetchRoster());
      },
      setPeerVisibility: async (userId, hidden) => {
        await usersApi.setPeerVisibility(userId, hidden);
        await dispatch(fetchRoster());
      },
      removeFromRoster: async (userId) => {
        await usersApi.remove(userId);
        await dispatch(fetchRoster());
      },
      setManager: async (userId, managerId) => {
        await usersApi.setManager(userId, managerId);
        await dispatch(fetchRoster());
      },
    }),
    [dispatch],
  );

  const headerActions =
    me?.role === 'admin' ? (
      <>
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
      </>
    ) : null;

  return (
    <>
      <RolesPage
        roster={people}
        source={source}
        viewerId={me?.id}
        viewerIsAdmin={me?.role === 'admin'}
        team={teamScope}
        orgNodes={org.isReal ? org.nodes : undefined}
        unassigned={org.isReal ? org.unassigned : undefined}
        canEditLines={isAdmin}
        headerActions={headerActions}
        error={error}
        onDismissError={() => dispatch(clearTeamsError())}
      />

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
    </>
  );
};

export default Roles;
