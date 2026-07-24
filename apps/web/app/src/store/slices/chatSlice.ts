import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { createSelector } from 'reselect';
import type { RootState } from '../store';
import { chatApi, type ApiChatMessage, type ApiChatThread } from '@services/api';

/**
 * Manager-help chat. The widget mounts in the app shell (outside the router
 * outlet), so this state — open panel, active peer, threads — survives every
 * route change; that's what keeps a conversation alive while you navigate.
 */

export const fetchThreads = createAsyncThunk('chat/threads', () => chatApi.threads());

export const fetchMessages = createAsyncThunk(
  'chat/messages',
  async (input: { peerId: string; after?: string }) => ({
    peerId: input.peerId,
    append: Boolean(input.after),
    messages: await chatApi.messages(input.peerId, input.after),
  }),
);

export const sendMessage = createAsyncThunk(
  'chat/send',
  async (input: { peerId: string; text: string }) => ({
    peerId: input.peerId,
    message: await chatApi.send(input.peerId, input.text),
  }),
);

export const markThreadRead = createAsyncThunk('chat/markRead', async (peerId: string) => {
  await chatApi.markRead(peerId);
  return peerId;
});

export const convertMessageToTask = createAsyncThunk(
  'chat/toTask',
  async (input: { messageId: string; peerId: string }) => ({
    peerId: input.peerId,
    ...(await chatApi.toTask(input.messageId)),
  }),
);

export interface ChatState {
  open: boolean;
  /** Peer whose thread is on screen; null = contacts list. */
  activePeerId: string | null;
  threads: ApiChatThread[];
  messagesByPeer: Record<string, ApiChatMessage[]>;
  error: string | null;
}

const initialState: ChatState = {
  open: false,
  activePeerId: null,
  threads: [],
  messagesByPeer: {},
  error: null,
};

const mergeMessages = (existing: ApiChatMessage[] = [], incoming: ApiChatMessage[]) => {
  const seen = new Set(existing.map((m) => m.id));
  const merged = [...existing, ...incoming.filter((m) => !seen.has(m.id))];
  return merged.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
};

const chatSlice = createSlice({
  name: 'chat',
  initialState,
  reducers: {
    toggleChat(state, action: PayloadAction<boolean | undefined>) {
      state.open = action.payload ?? !state.open;
    },
    openThread(state, action: PayloadAction<string>) {
      state.open = true;
      state.activePeerId = action.payload;
    },
    backToContacts(state) {
      state.activePeerId = null;
    },
    clearChatError(state) {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchThreads.fulfilled, (state, action) => {
        state.threads = action.payload;
      })
      .addCase(fetchMessages.fulfilled, (state, action) => {
        const { peerId, append, messages } = action.payload;
        state.messagesByPeer[peerId] = append
          ? mergeMessages(state.messagesByPeer[peerId], messages)
          : mergeMessages(messages, state.messagesByPeer[peerId] ?? []);
      })
      .addCase(sendMessage.fulfilled, (state, action) => {
        const { peerId, message } = action.payload;
        state.messagesByPeer[peerId] = mergeMessages(state.messagesByPeer[peerId], [message]);
      })
      .addCase(markThreadRead.fulfilled, (state, action) => {
        const thread = state.threads.find((t) => t.peerId === action.payload);
        if (thread) thread.unread = 0;
      })
      .addCase(convertMessageToTask.fulfilled, (state, action) => {
        const { peerId, message } = action.payload;
        const list = state.messagesByPeer[peerId];
        if (!list) return;
        const i = list.findIndex((m) => m.id === message.id);
        if (i >= 0) list[i] = message;
      });

    builder.addMatcher(
      (action): action is { type: string; error: { message?: string } } =>
        action.type.startsWith('chat/') && action.type.endsWith('/rejected'),
      (state, action) => {
        state.error = action.error.message ?? 'Chat request failed';
      },
    );
  },
});

export const { toggleChat, openThread, backToContacts, clearChatError } = chatSlice.actions;

const selectChatState = (state: RootState) => state.chat;
export const selectChatOpen = createSelector(selectChatState, (s) => s.open);
export const selectActivePeerId = createSelector(selectChatState, (s) => s.activePeerId);
export const selectThreads = createSelector(selectChatState, (s) => s.threads);
export const selectChatError = createSelector(selectChatState, (s) => s.error);
export const selectUnreadTotal = createSelector(selectThreads, (threads) =>
  threads.reduce((sum, t) => sum + t.unread, 0),
);
export const selectMessagesFor = (peerId: string | null) =>
  createSelector(selectChatState, (s) => (peerId ? (s.messagesByPeer[peerId] ?? []) : []));

export default chatSlice.reducer;
