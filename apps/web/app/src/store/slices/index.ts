import { combineReducers } from '@reduxjs/toolkit';
import userReducer from './userSlice';
import teamsReducer from './teamsSlice';
import tasksReducer from './tasksSlice';
import chatReducer from './chatSlice';
import callReducer from './callSlice';
import joinRequestsReducer from './joinRequestsSlice';
import extractedActivityReducer from './extractedActivitySlice';
import appMetaReducer from './appMetaSlice';
import notificationsReducer from './notificationsSlice';

export const rootReducer = combineReducers({
  user: userReducer,
  teams: teamsReducer,
  tasks: tasksReducer,
  chat: chatReducer,
  call: callReducer,
  joinRequests: joinRequestsReducer,
  extractedActivity: extractedActivityReducer,
  appMeta: appMetaReducer,
  notifications: notificationsReducer,
});
