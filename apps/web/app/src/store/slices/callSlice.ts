import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { createSelector } from 'reselect';
import type { RootState } from '../store';

/**
 * Twin call state — lives in Redux (not page state) so the call overlay,
 * mounted at the app shell, keeps running across route changes. A call targets
 * either a specific person's twin (`peerId`) or the org leader twin (null).
 */
export interface CallState {
  active: boolean;
  /** Whose twin we're calling; null = the leader/check-in twin. */
  peerId: string | null;
  /** Display name for the call header. */
  peerName: string | null;
}

const initialState: CallState = { active: false, peerId: null, peerName: null };

const callSlice = createSlice({
  name: 'call',
  initialState,
  reducers: {
    /** Call a specific person's twin. */
    startTwinCallWith(state, action: PayloadAction<{ peerId: string; peerName: string }>) {
      state.active = true;
      state.peerId = action.payload.peerId;
      state.peerName = action.payload.peerName;
    },
    /** Call the org leader/check-in twin. */
    startTwinCall(state) {
      state.active = true;
      state.peerId = null;
      state.peerName = null;
    },
    endTwinCall(state) {
      state.active = false;
      state.peerId = null;
      state.peerName = null;
    },
  },
});

export const { startTwinCall, startTwinCallWith, endTwinCall } = callSlice.actions;

const selectCallState = (state: RootState) => state.call;
export const selectCallActive = createSelector(selectCallState, (s) => s.active);
export const selectCallPeerId = createSelector(selectCallState, (s) => s.peerId);
export const selectCallPeerName = createSelector(selectCallState, (s) => s.peerName);
export default callSlice.reducer;
