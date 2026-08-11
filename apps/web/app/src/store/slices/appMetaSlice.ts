import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { createSelector } from 'reselect';
import type { RootState } from '../store';

/**
 * Runtime app metadata, fetched once on boot from GET /api/meta. The important
 * bit is `dataMode`: it lets the UI show demo-only scaffolding (seeded join
 * requests, mock integrations) when the API is running in demo mode, while
 * keeping real mode clean — one build, behaviour driven by which backend it's
 * talking to. Starts `'unknown'` until the fetch resolves; treat unknown as
 * NOT demo so real mode is the safe default.
 */

export type DataMode = 'real' | 'demo' | 'unknown';

interface AppMetaState {
  dataMode: DataMode;
}

const initialState: AppMetaState = { dataMode: 'unknown' };

const appMetaSlice = createSlice({
  name: 'appMeta',
  initialState,
  reducers: {
    setDataMode(state, action: PayloadAction<DataMode>) {
      state.dataMode = action.payload;
    },
  },
});

export const { setDataMode } = appMetaSlice.actions;

export const selectDataMode = (state: RootState): DataMode => state.appMeta.dataMode;

/** True only when the backend explicitly reports demo mode. */
export const selectIsDemo = createSelector(selectDataMode, (m) => m === 'demo');

export default appMetaSlice.reducer;
