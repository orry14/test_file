'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tokenAPI', {
  getUsage: () => ipcRenderer.invoke('usage:get'),
  addCheckin: (data) => ipcRenderer.invoke('checkin:add', data),
  listCheckins: () => ipcRenderer.invoke('checkin:list'),
  addCheckinCall: (data) => ipcRenderer.invoke('checkin:addCall', data),
  listCheckinCalls: () => ipcRenderer.invoke('checkin:listCalls'),
  finalizeCheckinCall: (data) => ipcRenderer.invoke('checkin:finalizeCall', data),
  narrateSession: (id) => ipcRenderer.invoke('narrate:session', id),
  generateStory: (args) => ipcRenderer.invoke('story:generate', args),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  setSessionPrivate: (id, isPrivate) => ipcRenderer.invoke('session:setPrivate', { id, private: isPrivate }),
  openWindow: (mode, arg) => ipcRenderer.invoke('window:open', mode, arg),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  saveRosterTemplate: (csv) => ipcRenderer.invoke('roster:saveTemplate', csv),
  openScreenRecordingSettings: () => ipcRenderer.invoke('perm:openScreenRecording'),
  screenPermissionStatus: () => ipcRenderer.invoke('perm:screenStatus'),
  openLogs: () => ipcRenderer.invoke('logs:open'),
  revealLogs: () => ipcRenderer.invoke('logs:reveal'),
  logsPath: () => ipcRenderer.invoke('logs:path'),
  logClient: (level, text) => ipcRenderer.send('log:renderer', { level, text }),
  syncStatus: () => ipcRenderer.invoke('sync:status'),
  syncEnroll: (data) => ipcRenderer.invoke('sync:enroll', data),
  requestOtp: (data) => ipcRenderer.invoke('auth:requestOtp', data),
  enrollWithOtp: (data) => ipcRenderer.invoke('auth:enrollWithOtp', data),
  syncAuditLog: () => ipcRenderer.invoke('sync:auditLog'),
  syncLogout: () => ipcRenderer.invoke('sync:logout'),
  syncMyRole: () => ipcRenderer.invoke('sync:myRole'),
  syncTeamSnapshot: () => ipcRenderer.invoke('sync:teamSnapshot'),
  syncMemberSnapshot: (memberId) => ipcRenderer.invoke('sync:memberSnapshot', memberId),
  syncMyTeams: () => ipcRenderer.invoke('sync:myTeams'),
  syncMyOrgs: () => ipcRenderer.invoke('sync:myOrgs'),
  syncSwitchOrg: (orgId) => ipcRenderer.invoke('sync:switchOrg', { orgId }),
  projectSyncList: () => ipcRenderer.invoke('projects:syncList'),
  projectSetSync: (args) => ipcRenderer.invoke('projects:setSync', args),
  syncMembersList: () => ipcRenderer.invoke('sync:membersList'),
  syncAdminOp: (op) => ipcRenderer.invoke('sync:adminOp', op),
  syncSetManager: (targetUserId, managerId) => ipcRenderer.invoke('sync:setManager', { targetUserId, managerId }),
  syncProfile: (changed) => ipcRenderer.invoke('sync:profile', changed),
  // Report layer. Each resolves the server payload or null — the views treat
  // null as "nothing generated for this window yet".
  teamDigest: (args) => ipcRenderer.invoke('sync:teamDigest', args),
  captureStatus: () => ipcRenderer.invoke('capture:status'),
  workReport: (args) => ipcRenderer.invoke('sync:workReport', args),
  oneOnOnePrep: (args) => ipcRenderer.invoke('sync:oneOnOnePrep', args),
  onePager: (args) => ipcRenderer.invoke('sync:onePager', args),
  adjustItem: (args) => ipcRenderer.invoke('sync:adjustItem', args),
  // Single-window navigation: main process sends { mode, arg } whenever the
  // tray menu (or anything else) wants the app to switch views in-place.
  // Replaces the old per-window 'navigate'/'select-session' channels from
  // when each view was its own BrowserWindow.
  onGoto: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('goto', handler);
    return () => ipcRenderer.removeListener('goto', handler);
  },
  onLiveDelta: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('live:delta', handler);
    return () => ipcRenderer.removeListener('live:delta', handler);
  },
  onLiveDone: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('live:done', handler);
    return () => ipcRenderer.removeListener('live:done', handler);
  },

  // Chat — channels, DMs and shared session threads, over the device door.
  chatProjectWork: (args) => ipcRenderer.invoke('chat:projectWork', args),
  chatProjectDocs: (args) => ipcRenderer.invoke('chat:projectDocs', args),
  chatDocReview: (args) => ipcRenderer.invoke('chat:docReview', args),
  docsGenerateNow: (args) => ipcRenderer.invoke('docs:generateNow', args),
  chatSearch: (args) => ipcRenderer.invoke('chat:search', args),
  chatTranscript: (args) => ipcRenderer.invoke('chat:transcript', args),
  chatTranscriptViews: () => ipcRenderer.invoke('chat:transcriptViews'),
  chatInbox: () => ipcRenderer.invoke('chat:inbox'),
  chatDirectory: () => ipcRenderer.invoke('chat:directory'),
  chatThread: (args) => ipcRenderer.invoke('chat:thread', args),
  chatMembers: (args) => ipcRenderer.invoke('chat:members', args),
  chatPost: (args) => ipcRenderer.invoke('chat:post', args),
  chatMarkRead: (args) => ipcRenderer.invoke('chat:markRead', args),
  chatStreamTicket: () => ipcRenderer.invoke('chat:streamTicket'),
  chatBadge: (count) => ipcRenderer.invoke('chat:badge', count),
  chatReact: (args) => ipcRenderer.invoke('chat:react', args),
  chatEdit: (args) => ipcRenderer.invoke('chat:edit', args),
  chatDelete: (args) => ipcRenderer.invoke('chat:delete', args),
  chatReplies: (args) => ipcRenderer.invoke('chat:replies', args),
  chatAgentAnswer: (args) => ipcRenderer.invoke('chat:agentAnswer', args),

  // Workbench — run a Claude session in a real project and stream it back.
  workbenchProjects: () => ipcRenderer.invoke('workbench:projects'),
  workbenchOverlaps: (args) => ipcRenderer.invoke('workbench:overlaps', args),
  workbenchCommits: (args) => ipcRenderer.invoke('workbench:commits', args),
  collabOverview: (args) => ipcRenderer.invoke('collab:overview', args),
  collabCollaborators: (args) => ipcRenderer.invoke('collab:collaborators', args),
  collabWhoKnows: (args) => ipcRenderer.invoke('collab:whoKnows', args),
  // Projects page — the web /projects "People" flow (collaborators, invite,
  // approve/decline, revoke, work attribution, founder/discovery settings),
  // keyed by an explicit project key. Every write is authorized server-side.
  peoplePanel: (args) => ipcRenderer.invoke('people:panel', args),
  peopleRoster: (args) => ipcRenderer.invoke('people:roster', args),
  peopleInvite: (args) => ipcRenderer.invoke('people:invite', args),
  peopleDecide: (args) => ipcRenderer.invoke('people:decide', args),
  peopleRevoke: (args) => ipcRenderer.invoke('people:revoke', args),
  peopleRespond: (args) => ipcRenderer.invoke('people:respond', args),
  peopleRequest: (args) => ipcRenderer.invoke('people:request', args),
  peopleChanges: (args) => ipcRenderer.invoke('people:changes', args),
  peopleAttribution: (args) => ipcRenderer.invoke('people:attribution', args),
  peopleAdmin: (args) => ipcRenderer.invoke('people:admin', args),
  peopleSetFounder: (args) => ipcRenderer.invoke('people:setFounder', args),
  peopleSetDiscoverable: (args) => ipcRenderer.invoke('people:setDiscoverable', args),
  workbenchShowCommit: (args) => ipcRenderer.invoke('workbench:showCommit', args),
  workbenchCompareRefs: (args) => ipcRenderer.invoke('workbench:compareRefs', args),
  workbenchSessions: (args) => ipcRenderer.invoke('workbench:sessions', args),
  workbenchTranscript: (args) => ipcRenderer.invoke('workbench:transcript', args),
  workbenchPickPaths: (args) => ipcRenderer.invoke('workbench:pickPaths', args),
  workbenchRename: (args) => ipcRenderer.invoke('workbench:rename', args),
  workbenchOptions: () => ipcRenderer.invoke('workbench:options'),
  workbenchStart: (args) => ipcRenderer.invoke('workbench:start', args),
  workbenchStop: (runId) => ipcRenderer.invoke('workbench:stop', runId),
  workbenchPermission: (args) => ipcRenderer.invoke('workbench:permission', args),
  workbenchActive: () => ipcRenderer.invoke('workbench:active'),
  onWorkbenchEvent: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('workbench:event', handler);
    return () => ipcRenderer.removeListener('workbench:event', handler);
  },
  // Names arrive after the list does — the batch runs on this machine and the
  // list must not wait on it.
  projectGitStat: (dir) => ipcRenderer.invoke('project:gitStat', dir),
  projectReveal: (dir) => ipcRenderer.invoke('project:reveal', dir),
  projectOpenTerminal: (dir) => ipcRenderer.invoke('project:openTerminal', dir),
  claudeStatus: (args) => ipcRenderer.invoke('claude:status', args),
  claudeSignIn: () => ipcRenderer.invoke('claude:signIn'),
  onClaudeStatus: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('claude:status-changed', handler);
    return () => ipcRenderer.removeListener('claude:status-changed', handler);
  },
  onWorkbenchSessionsUpdated: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('workbench:sessions-updated', handler);
    return () => ipcRenderer.removeListener('workbench:sessions-updated', handler);
  },
});

// Practice call bridge. The vendor's Sami embed calls
// `window.app.napsterCreateConnection(...)`, so we expose the same shape here
// and route it to the main process (which holds the Napster API key).
contextBridge.exposeInMainWorld('app', {
  napsterCreateConnection: (input) => ipcRenderer.invoke('napster:createConnection', input),
  napsterListCompanions: () => ipcRenderer.invoke('napster:listCompanions'),
});
