import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { createSelector } from 'reselect';
import type { RootState } from '../store';
import type { Team, TeamMember, TeamRole } from '@appTypes/models';
import {
  teamsApi,
  usersApi,
  invitesApi,
  displayNameOf,
  type ApiCreateInvitesResult,
  type ApiTeam,
  type ApiUser,
} from '@services/api';

/**
 * Teams + roster, backed by team-management-api (the mock adminTeamsSlice this
 * replaces kept everything in memory). Also owns the globally-selected team —
 * the TopBar switcher writes it, every team-scoped page reads it.
 */

/* ------------------------------------------------------------- mappers ----- */

/** API team → UI team (adds the derived `memberIds` projection). */
export const toTeam = (t: ApiTeam): Team => ({
  id: t.id,
  name: t.name,
  description: t.description,
  color: t.color,
  members: t.members.map(({ userId, role, addedAt }) => ({ userId, role, addedAt })),
  memberIds: t.members.map((m) => m.userId),
  createdBy: t.createdBy,
  createdAt: t.createdAt,
});

/**
 * API user → the UI's TeamMember view shape. Activity fields (current task,
 * status, action items) come from the twin/ingest layer which isn't wired yet,
 * so they're empty-state values — real users, no fabricated activity.
 */
export const toTeamMember = (u: ApiUser): TeamMember => ({
  id: u.id,
  name: displayNameOf(u.name, u.email),
  email: u.email,
  avatarUrl: u.avatarDataUrl ?? '',
  role: u.role === 'admin' ? 'Admin' : 'Member',
  hideFromPeers: u.hideFromPeers === true,
  team: '',
  status: 'idle',
  currentTask: u.status === 'invited' ? 'Hasn’t signed in yet' : 'No activity ingested yet',
  source: 'Check-in',
  lastCheckIn: u.lastLoginAt ?? u.createdAt,
  openActionItems: 0,
  invited: u.status === 'invited',
  managerId: u.managerId ?? null,
});

/* -------------------------------------------------------------- thunks ----- */

/**
 * Both of these are dispatched from more than one place on a cold load — the
 * TopBar switcher and `useOrgSource` each want the teams; the roster is wanted
 * by the org views and the help widget. Effects run child-before-parent, so the
 * second dispatch fired while the first was still in flight and every Overview
 * load made the same request twice. `condition` drops the duplicate: a fetch
 * that's already running is not started again. A fetch once the data is `ready`
 * still goes through, so an explicit refresh keeps working.
 */
export const fetchTeams = createAsyncThunk(
  'teams/fetchTeams',
  async () => {
    const teams = await teamsApi.list();
    return teams.map(toTeam);
  },
  {
    condition: (_arg, { getState }) =>
      (getState() as RootState).teams.teamsStatus !== 'loading',
  },
);

export const fetchRoster = createAsyncThunk(
  'teams/fetchRoster',
  async () => {
    const users = await usersApi.list();
    return users.map(toTeamMember);
  },
  {
    condition: (_arg, { getState }) =>
      (getState() as RootState).teams.rosterStatus !== 'loading',
  },
);

export const createTeam = createAsyncThunk(
  'teams/createTeam',
  async (input: { name: string; description?: string; memberIds?: string[] }) => {
    const created = await teamsApi.create({
      name: input.name,
      ...(input.description?.trim() ? { description: input.description.trim() } : {}),
      ...(input.memberIds?.length ? { memberIds: input.memberIds } : {}),
    });
    return toTeam(created);
  },
);

export const renameTeam = createAsyncThunk(
  'teams/renameTeam',
  async (input: { id: string; name: string; description?: string }) => {
    const updated = await teamsApi.update(input.id, {
      name: input.name,
      description: input.description ?? '',
    });
    return toTeam(updated);
  },
);

export const deleteTeam = createAsyncThunk('teams/deleteTeam', async (id: string) => {
  await teamsApi.remove(id);
  return id;
});

export const assignMembers = createAsyncThunk(
  'teams/assignMembers',
  async (input: { teamId: string; memberIds: string[]; role?: TeamRole }) => {
    const updated = await teamsApi.addMembers(input.teamId, input.memberIds, input.role);
    return toTeam(updated);
  },
);

export const unassignMember = createAsyncThunk(
  'teams/unassignMember',
  async (input: { teamId: string; memberId: string }) => {
    const updated = await teamsApi.removeMember(input.teamId, input.memberId);
    return toTeam(updated);
  },
);

export const setMemberRole = createAsyncThunk(
  'teams/setMemberRole',
  async (input: { teamId: string; userId: string; role: TeamRole }) => {
    const updated = await teamsApi.setMemberRole(input.teamId, input.userId, input.role);
    return toTeam(updated);
  },
);

/**
 * Org invitation by email (admin-only server-side) — a real emailed invite;
 * the person joins the roster when they accept. Used by the create-team modal,
 * where no team exists yet to carry on the invitation.
 */
export const inviteMember = createAsyncThunk(
  'teams/inviteMember',
  async (email: string): Promise<ApiCreateInvitesResult> => invitesApi.create([email]),
);

/**
 * Invite by email INTO a team (admin or that team's manager). An active org
 * member is added on the spot ('added' — team + roster update together);
 * anyone else gets an emailed org invitation carrying the team ('invited')
 * and lands on it at acceptance, or already had one pending ('pending').
 */
export const inviteToTeam = createAsyncThunk(
  'teams/inviteToTeam',
  async (input: { teamId: string; email: string }) => {
    const res = await teamsApi.invite(input.teamId, input.email);
    if (res.status === 'added') {
      return { status: 'added' as const, team: toTeam(res.team), member: toTeamMember(res.user) };
    }
    return res;
  },
);

/* --------------------------------------------------------------- slice ----- */

const SELECTED_TEAM_KEY = 'lead.selectedTeamId';

const loadSelectedTeamId = (): string | null => {
  try {
    return localStorage.getItem(SELECTED_TEAM_KEY);
  } catch {
    return null;
  }
};

export interface TeamsState {
  teams: Team[];
  roster: TeamMember[];
  /** The team the whole app is currently scoped to (TopBar switcher). */
  selectedTeamId: string | null;
  teamsStatus: 'idle' | 'loading' | 'ready' | 'error';
  rosterStatus: 'idle' | 'loading' | 'ready' | 'error';
  /** Last mutation/fetch error — pages surface this inline. */
  error: string | null;
}

const initialState: TeamsState = {
  teams: [],
  roster: [],
  selectedTeamId: loadSelectedTeamId(),
  teamsStatus: 'idle',
  rosterStatus: 'idle',
  error: null,
};

const upsertTeam = (state: TeamsState, team: Team) => {
  const i = state.teams.findIndex((t) => t.id === team.id);
  if (i >= 0) state.teams[i] = team;
  else state.teams.unshift(team);
};

const teamsSlice = createSlice({
  name: 'teams',
  initialState,
  reducers: {
    setSelectedTeam(state, action: PayloadAction<string | null>) {
      state.selectedTeamId = action.payload;
      try {
        if (action.payload) localStorage.setItem(SELECTED_TEAM_KEY, action.payload);
        else localStorage.removeItem(SELECTED_TEAM_KEY);
      } catch {
        /* storage unavailable — selection just won't persist */
      }
    },
    clearTeamsError(state) {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchTeams.pending, (state) => {
        state.teamsStatus = 'loading';
      })
      .addCase(fetchTeams.fulfilled, (state, action) => {
        state.teams = action.payload;
        state.teamsStatus = 'ready';
        // Heal a stale/foreign selection; default to the first visible team.
        if (!state.teams.some((t) => t.id === state.selectedTeamId)) {
          state.selectedTeamId = state.teams[0]?.id ?? null;
        }
      })
      .addCase(fetchTeams.rejected, (state, action) => {
        state.teamsStatus = 'error';
        state.error = action.error.message ?? 'Could not load teams';
      })
      .addCase(fetchRoster.pending, (state) => {
        state.rosterStatus = 'loading';
      })
      .addCase(fetchRoster.fulfilled, (state, action) => {
        state.roster = action.payload;
        state.rosterStatus = 'ready';
      })
      .addCase(fetchRoster.rejected, (state, action) => {
        state.rosterStatus = 'error';
        state.error = action.error.message ?? 'Could not load the roster';
      })
      .addCase(createTeam.fulfilled, (state, action) => {
        state.teams.unshift(action.payload);
        state.selectedTeamId ??= action.payload.id;
      })
      .addCase(deleteTeam.fulfilled, (state, action) => {
        state.teams = state.teams.filter((t) => t.id !== action.payload);
        if (state.selectedTeamId === action.payload) {
          state.selectedTeamId = state.teams[0]?.id ?? null;
        }
      })
      .addCase(inviteToTeam.fulfilled, (state, action) => {
        // 'invited'/'pending' change nothing here — the person has no roster
        // row until they accept; the page surfaces them via pending invites.
        const payload = action.payload;
        if (payload.status !== 'added') return;
        upsertTeam(state, payload.team);
        if (!state.roster.some((m) => m.id === payload.member.id)) {
          state.roster.push(payload.member);
        }
      });

    // Every thunk that returns the updated team folds in the same way.
    for (const thunk of [renameTeam, assignMembers, unassignMember, setMemberRole]) {
      builder.addCase(thunk.fulfilled, (state, action) => {
        upsertTeam(state, action.payload);
      });
    }

    // Any rejected mutation surfaces its server message.
    builder.addMatcher(
      (action): action is { type: string; error: { message?: string } } =>
        action.type.startsWith('teams/') && action.type.endsWith('/rejected'),
      (state, action) => {
        state.error = action.error.message ?? 'Something went wrong';
      },
    );
  },
});

export const { setSelectedTeam, clearTeamsError } = teamsSlice.actions;

/* ----------------------------------------------------------- selectors ----- */

const selectTeamsState = (state: RootState) => state.teams;

export const selectTeams = createSelector(selectTeamsState, (s) => s.teams);
export const selectRoster = createSelector(selectTeamsState, (s) => s.roster);
export const selectTeamsStatus = createSelector(selectTeamsState, (s) => s.teamsStatus);
export const selectRosterStatus = createSelector(selectTeamsState, (s) => s.rosterStatus);
export const selectTeamsError = createSelector(selectTeamsState, (s) => s.error);
export const selectSelectedTeamId = createSelector(selectTeamsState, (s) => s.selectedTeamId);

export const selectSelectedTeam = createSelector(
  selectTeams,
  selectSelectedTeamId,
  (teams, id) => teams.find((t) => t.id === id) ?? null,
);

/** Teams the given user belongs to (any per-team role). */
export const selectTeamsForUser = (userId: string | undefined) =>
  createSelector(selectTeams, (teams) =>
    userId ? teams.filter((t) => t.memberIds.includes(userId)) : [],
  );

/** Whether the given user manages at least one team (per-team role). */
export const makeSelectIsManagerAnywhere = (userId: string | undefined) =>
  createSelector(selectTeams, (teams) =>
    userId
      ? teams.some((t) => t.members.some((m) => m.userId === userId && m.role === 'manager'))
      : false,
  );

export default teamsSlice.reducer;
