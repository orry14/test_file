import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { createSelector } from 'reselect';
import type { RootState } from '../store';

// ─── Types ───────────────────────────────────────────────
export interface UiState {
  /** Dev id whose profile drawer is open, or null. */
  selectedDevId: string | null;
  /** Whether the twin-ask panel is open. */
  twinOpen: boolean;
}

const initialState: UiState = {
  selectedDevId: null,
  twinOpen: false,
};

// ─── Slice ───────────────────────────────────────────────
const uiSlice = createSlice({
  name: 'ui',
  initialState,
  reducers: {
    selectDev(state, action: PayloadAction<string | null>) {
      state.selectedDevId = action.payload;
    },
    setTwinOpen(state, action: PayloadAction<boolean>) {
      state.twinOpen = action.payload;
    },
    resetUi() {
      return initialState;
    },
  },
});

export const { selectDev, setTwinOpen, resetUi } = uiSlice.actions;

// ─── Selectors ───────────────────────────────────────────
const selectUiState = (state: RootState) => state.ui;

export const selectSelectedDevId = createSelector(selectUiState, (ui) => ui.selectedDevId);
export const selectTwinOpen = createSelector(selectUiState, (ui) => ui.twinOpen);

export default uiSlice.reducer;
