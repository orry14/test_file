import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import { createSelector } from 'reselect';
import type { RootState } from '../store';
import {
  tasksApi,
  type ApiTask,
  type TaskListQuery,
  type TaskPriority,
  type TaskSource,
  type TaskStatus,
} from '@services/api';

/**
 * Tasks, backed by team-management-api (partnership-board rules on Lead's
 * role model). The server already scopes listings to the caller's role, so
 * the slice holds exactly what this user may see.
 */

export const fetchTasks = createAsyncThunk('tasks/fetch', async (q: TaskListQuery = {}) => {
  return tasksApi.list(q);
});

export const createTask = createAsyncThunk(
  'tasks/create',
  async (input: {
    title: string;
    notes?: string;
    source?: TaskSource;
    ownerId?: string;
    teamId?: string;
    priority?: TaskPriority;
    deadline?: string;
  }) => tasksApi.create(input),
);

export const updateTask = createAsyncThunk(
  'tasks/update',
  async (input: {
    id: string;
    patch: Partial<{
      title: string;
      notes: string;
      ownerId: string;
      teamId: string;
      priority: TaskPriority;
      deadline: string | null;
      status: TaskStatus;
    }>;
  }) => tasksApi.update(input.id, input.patch),
);

export const deleteTask = createAsyncThunk('tasks/delete', async (id: string) => {
  await tasksApi.remove(id);
  return id;
});

export interface TasksState {
  tasks: ApiTask[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
}

const initialState: TasksState = { tasks: [], status: 'idle', error: null };

const upsert = (state: TasksState, task: ApiTask) => {
  const i = state.tasks.findIndex((t) => t.id === task.id);
  if (i >= 0) state.tasks[i] = task;
  else state.tasks.unshift(task);
};

const tasksSlice = createSlice({
  name: 'tasks',
  initialState,
  reducers: {
    clearTasksError(state) {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchTasks.pending, (state) => {
        state.status = 'loading';
      })
      .addCase(fetchTasks.fulfilled, (state, action) => {
        state.tasks = action.payload;
        state.status = 'ready';
      })
      .addCase(fetchTasks.rejected, (state, action) => {
        state.status = 'error';
        state.error = action.error.message ?? 'Could not load tasks';
      })
      .addCase(createTask.fulfilled, (state, action) => {
        state.tasks.unshift(action.payload);
      })
      .addCase(updateTask.fulfilled, (state, action) => {
        upsert(state, action.payload);
      })
      .addCase(deleteTask.fulfilled, (state, action) => {
        state.tasks = state.tasks.filter((t) => t.id !== action.payload);
      });

    builder.addMatcher(
      (action): action is { type: string; error: { message?: string } } =>
        action.type.startsWith('tasks/') && action.type.endsWith('/rejected'),
      (state, action) => {
        state.error = action.error.message ?? 'Something went wrong';
      },
    );
  },
});

export const { clearTasksError } = tasksSlice.actions;

const selectTasksState = (state: RootState) => state.tasks;
export const selectTasks = createSelector(selectTasksState, (s) => s.tasks);
export const selectTasksStatus = createSelector(selectTasksState, (s) => s.status);
export const selectTasksError = createSelector(selectTasksState, (s) => s.error);

export default tasksSlice.reducer;
