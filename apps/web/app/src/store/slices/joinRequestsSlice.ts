import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { createSelector } from 'reselect';
import type { RootState } from '../store';

/**
 * Team join requests — the member-initiated "request to join a team → admin
 * approves" flow (FR: onboarding for users not yet on a team).
 *
 * UI-ONLY MOCK for the demo: state lives here in Redux, seeded with a few dummy
 * pending requests so an admin has something to approve out of the box. Swap the
 * reducers for real calls (POST /api/teams/:id/join-requests, GET
 * /api/teams/join-requests, approve/reject) once the backend module lands.
 */

export type JoinRequestStatus = 'pending' | 'approved' | 'rejected';

export interface JoinRequest {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  teamId: string;
  teamName: string;
  /** Optional note the requester adds ("why I should be on this team"). */
  note?: string;
  status: JoinRequestStatus;
  /** ISO timestamp. */
  createdAt: string;
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

/**
 * Demo-only seed. NOT loaded by default — the panel starts empty in real mode.
 * On boot, if the API reports demo mode, `hydrateDemoSeed` loads these so a
 * demo has something to approve out of the box. Real mode never sees them.
 */
const DEMO_SEED: JoinRequest[] = [
  {
    id: 'jr-seed-1',
    userId: 'seed-user-1',
    userName: 'Priya Nair',
    userEmail: 'priya.nair@napster.com',
    teamId: 'seed-team-eng',
    teamName: 'Engineering',
    note: 'Moving onto the platform squad — please add me.',
    status: 'pending',
    createdAt: hoursAgo(3),
  },
  {
    id: 'jr-seed-2',
    userId: 'seed-user-2',
    userName: 'Marco Rossi',
    userEmail: 'marco.rossi@napster.com',
    teamId: 'seed-team-design',
    teamName: 'Design',
    status: 'pending',
    createdAt: hoursAgo(20),
  },
  {
    id: 'jr-seed-3',
    userId: 'seed-user-3',
    userName: 'Wei Chen',
    userEmail: 'wei.chen@napster.com',
    teamId: 'seed-team-eng',
    teamName: 'Engineering',
    note: 'Transferred over from partnerships.',
    status: 'pending',
    createdAt: hoursAgo(46),
  },
];

interface JoinRequestsState {
  requests: JoinRequest[];
}

const initialState: JoinRequestsState = { requests: [] };

let counter = 0;
const nextId = () => `jr-${Date.now()}-${counter++}`;

const slice = createSlice({
  name: 'joinRequests',
  initialState,
  reducers: {
    requestToJoin: {
      reducer(state, action: PayloadAction<JoinRequest>) {
        // One active request per user — drop any prior pending one first.
        state.requests = state.requests.filter(
          (r) => !(r.userId === action.payload.userId && r.status === 'pending'),
        );
        state.requests.unshift(action.payload);
      },
      prepare(input: {
        userId: string;
        userName: string;
        userEmail: string;
        teamId: string;
        teamName: string;
        note?: string;
      }) {
        return {
          payload: {
            id: nextId(),
            ...input,
            status: 'pending' as const,
            createdAt: new Date().toISOString(),
          },
        };
      },
    },
    /**
     * Load the demo seed — dispatched on boot ONLY when the API reports demo
     * mode. Idempotent: does nothing if any of the seeded ids are already
     * present, so a re-render / re-fetch can't duplicate them.
     */
    hydrateDemoSeed(state) {
      const seededIds = new Set(DEMO_SEED.map((r) => r.id));
      if (state.requests.some((r) => seededIds.has(r.id))) return;
      state.requests.unshift(...DEMO_SEED);
    },
    approveRequest(state, action: PayloadAction<string>) {
      const r = state.requests.find((x) => x.id === action.payload);
      if (r) r.status = 'approved';
    },
    rejectRequest(state, action: PayloadAction<string>) {
      const r = state.requests.find((x) => x.id === action.payload);
      if (r) r.status = 'rejected';
    },
  },
});

export const { requestToJoin, hydrateDemoSeed, approveRequest, rejectRequest } = slice.actions;

/* ----------------------------------------------------------- selectors ----- */

const selectState = (s: RootState) => s.joinRequests;

export const selectAllJoinRequests = createSelector(selectState, (s) => s.requests);

export const selectPendingJoinRequests = createSelector(selectAllJoinRequests, (rs) =>
  rs.filter((r) => r.status === 'pending'),
);

/** The signed-in user's current pending request (or null). Factory — pass the id. */
export const selectMyJoinRequest = (userId: string | undefined) =>
  createSelector(selectAllJoinRequests, (rs) =>
    userId ? (rs.find((r) => r.userId === userId && r.status === 'pending') ?? null) : null,
  );

export default slice.reducer;
