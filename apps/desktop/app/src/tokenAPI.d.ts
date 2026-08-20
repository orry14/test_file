// Ambient surface of the preload bridge (electron/preload.cjs). Loosely but
// honestly typed: every invoke resolves whatever the main process sends back.

interface TokenAPI {
  getUsage(): Promise<any>;
  addCheckin(data: unknown): Promise<any>;
  listCheckins(): Promise<any>;
  addCheckinCall(data: unknown): Promise<any>;
  listCheckinCalls(): Promise<any>;
  finalizeCheckinCall(data: unknown): Promise<any>;
  narrateSession(id: string): Promise<any>;
  generateStory(args: unknown): Promise<any>;
  getSettings(): Promise<any>;
  setSettings(patch: unknown): Promise<any>;
  setSessionPrivate(id: string, isPrivate: boolean): Promise<any>;
  openWindow(mode: string, arg?: unknown): Promise<any>;
  openExternal(url: string): Promise<any>;
  saveRosterTemplate(csv: string): Promise<any>;
  openScreenRecordingSettings(): Promise<any>;
  screenPermissionStatus(): Promise<any>;
  openLogs(): Promise<any>;
  revealLogs(): Promise<any>;
  logsPath(): Promise<any>;
  logClient(level: string, text: string): void;
  syncStatus(): Promise<any>;
  syncEnroll(data: unknown): Promise<any>;
  requestOtp(data: unknown): Promise<any>;
  enrollWithOtp(data: unknown): Promise<any>;
  syncAuditLog(): Promise<any>;
  syncLogout(): Promise<any>;
  syncMyRole(): Promise<any>;
  syncTeamSnapshot(): Promise<any>;
  syncMemberSnapshot(memberId: string): Promise<any>;
  syncMyTeams(): Promise<any>;
  syncMyOrgs(): Promise<any>;
  projectSyncList(): Promise<any>;
  projectSetSync(args: { project: string; rule: string }): Promise<any>;
  syncSwitchOrg(orgId: string): Promise<any>;
  syncMembersList(): Promise<any>;
  syncAdminOp(op: unknown): Promise<any>;
  syncSetManager(targetUserId: string, managerId: string | null): Promise<any>;
  syncProfile(changed: unknown): Promise<any>;
  teamDigest(args?: unknown): Promise<any>;
  captureStatus(): Promise<any>;
  workReport(args?: unknown): Promise<any>;
  oneOnOnePrep(args?: unknown): Promise<any>;
  onePager(args?: unknown): Promise<any>;
  adjustItem(args: unknown): Promise<any>;
  onGoto(cb: (data: any) => void): () => void;
  onLiveDelta(cb: (data: any) => void): () => void;
  onLiveDone(cb: (data: any) => void): () => void;
  chatProjectWork(args: { projectKey: string }): Promise<any>;
  chatProjectDocs(args: { projectKey: string }): Promise<any>;
  chatDocReview(args: { projectKey: string; kind: 'prd' | 'decisions'; reviewed: boolean }): Promise<any>;
  docsGenerateNow(args: { projectKey?: string; kind?: 'prd' | 'decisions' }): Promise<any>;
  chatSearch(args: { q: string }): Promise<any>;
  chatTranscript(args: { memberId: string; sessionId: string }): Promise<any>;
  chatTranscriptViews(): Promise<any>;
  chatInbox(): Promise<any>;
  chatDirectory(): Promise<any>;
  chatThread(args: unknown): Promise<any>;
  chatMembers(args: unknown): Promise<any>;
  chatPost(args: unknown): Promise<any>;
  chatMarkRead(args: unknown): Promise<any>;
  chatStreamTicket(): Promise<any>;
  chatBadge(count: number): Promise<any>;
  chatReact(args: unknown): Promise<any>;
  chatEdit(args: unknown): Promise<any>;
  chatDelete(args: unknown): Promise<any>;
  chatReplies(args: unknown): Promise<any>;
  chatAgentAnswer(args: unknown): Promise<any>;
  workbenchProjects(): Promise<any>;
  workbenchSessions(args?: unknown): Promise<any>;
  workbenchTranscript(args: unknown): Promise<any>;
  workbenchPickPaths(args?: unknown): Promise<any>;
  workbenchRename(args: unknown): Promise<any>;
  workbenchOptions(): Promise<any>;
  workbenchStart(args: unknown): Promise<any>;
  workbenchStop(runId: string): Promise<any>;
  workbenchPermission(args: unknown): Promise<any>;
  workbenchActive(): Promise<any>;
  onWorkbenchEvent(cb: (data: any) => void): () => void;
  projectGitStat(dir: string): Promise<any>;
  projectReveal(dir: string): Promise<any>;
  projectOpenTerminal(dir: string): Promise<any>;
  // Projects page "People" flow — collaborators, invite, approve/decline,
  // revoke, work attribution, and founder/discovery settings. All keyed by a
  // project key; every write is authorized server-side by the enrolled device.
  peoplePanel(args: { projectKey: string }): Promise<any>;
  peopleRoster(args?: unknown): Promise<any>;
  peopleInvite(args: { projectKey: string; memberId: string; note?: string }): Promise<any>;
  peopleDecide(args: { projectKey: string; memberId: string; approve: boolean }): Promise<any>;
  peopleRevoke(args: { projectKey: string; memberId: string }): Promise<any>;
  peopleRespond(args: { projectKey: string; accept: boolean }): Promise<any>;
  peopleRequest(args: { projectKey: string; note?: string }): Promise<any>;
  peopleChanges(args: { projectKey: string }): Promise<any>;
  peopleAttribution(args: { projectKey: string; feature?: string; member?: string }): Promise<any>;
  peopleAdmin(args: { projectKey: string }): Promise<any>;
  peopleSetFounder(args: {
    projectKey: string;
    memberId: string;
    expectedCurrentFounder?: string | null;
  }): Promise<any>;
  peopleSetDiscoverable(args: { projectKey: string; discoverable: boolean }): Promise<any>;
  claudeStatus(args?: unknown): Promise<any>;
  claudeSignIn(): Promise<any>;
  onClaudeStatus(cb: (data: any) => void): () => void;
  onWorkbenchSessionsUpdated(cb: (data: any) => void): () => void;
}

interface Window {
  tokenAPI: TokenAPI;
  app?: {
    napsterCreateConnection(input: unknown): Promise<any>;
    napsterListCompanions(): Promise<any>;
  };
}
