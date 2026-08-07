import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { createSelector } from 'reselect';
import type { RootState } from '../store';
import { notificationsApi, type ApiNotification, type NotificationListQuery } from '@services/api';

/**
 * The top-bar bell's feed, backed by team-management-api. The server scopes
 * every read to the caller, so the slice holds exactly this user's items.
 *
 * `unreadCount` is authoritative from the cheap `/unread-count` poll (the full
 * list is paginated and would undercount). Mark-read actions adjust it
 * optimistically so the badge reacts without waiting for the next poll.
 *
 * Demo mode never touches this slice — NotificationBell keeps its own local
 * fixtures there. This is real mode only.
 */

export const fetchNotifications = createAsyncThunk(
  'notifications/fetch',
  async (q: NotificationListQuery = {}) => notificationsApi.list(q),
);

export const fetchUnreadCount = createAsyncThunk('notifications/unreadCount', async () => {
  const { count } = await notificationsApi.unreadCount();
  return count;
});

export const markNotificationRead = createAsyncThunk(
  'notifications/markRead',
  async (id: string) => {
    await notificationsApi.markRead(id);
    return id;
  },
);

export const markAllNotificationsRead = createAsyncThunk(
  'notifications/markAllRead',
  async () => {
    await notificationsApi.markAllRead();
  },
);

export interface NotificationsState {
  items: ApiNotification[];
  unreadCount: number;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
}

const initialState: NotificationsState = {
  items: [],
  unreadCount: 0,
  status: 'idle',
  error: null,
};

const notificationsSlice = createSlice({
  name: 'notifications',
  initialState,
  reducers: {
    clearNotificationsError(state) {
      state.error = null;
    },
    /**
     * One arrived over the stream. Upsert by id, never blindly prepend: the
     * server dedupes by entity and re-surfaces an EXISTING row (same id, new
     * timestamp, unread again), so a repeat must not stack or double-count.
     */
    notificationArrived(state, action: PayloadAction<ApiNotification>) {
      const n = action.payload;
      const existing = state.items.find((i) => i.id === n.id);
      const wasUnread = existing ? !existing.read : false;
      if (existing) Object.assign(existing, n);
      else state.items.unshift(n);
      if (!n.read && !wasUnread) state.unreadCount += 1;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchNotifications.pending, (state) => {
        state.status = 'loading';
      })
      .addCase(fetchNotifications.fulfilled, (state, action) => {
        state.items = action.payload;
        state.status = 'ready';
      })
      .addCase(fetchNotifications.rejected, (state, action) => {
        state.status = 'error';
        state.error = action.error.message ?? 'Could not load notifications';
      })
      .addCase(fetchUnreadCount.fulfilled, (state, action) => {
        state.unreadCount = action.payload;
      })
      .addCase(markNotificationRead.fulfilled, (state, action) => {
        const item = state.items.find((n) => n.id === action.payload);
        if (item && !item.read) {
          item.read = true;
          state.unreadCount = Math.max(0, state.unreadCount - 1);
        }
      })
      .addCase(markAllNotificationsRead.fulfilled, (state) => {
        state.items.forEach((n) => {
          n.read = true;
        });
        state.unreadCount = 0;
      });
  },
});

export const { clearNotificationsError, notificationArrived } = notificationsSlice.actions;

const selectNotificationsState = (state: RootState) => state.notifications;
export const selectNotifications = createSelector(selectNotificationsState, (s) => s.items);
export const selectUnreadCount = createSelector(selectNotificationsState, (s) => s.unreadCount);
export const selectNotificationsStatus = createSelector(
  selectNotificationsState,
  (s) => s.status,
);

export default notificationsSlice.reducer;
