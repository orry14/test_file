import { apiClient } from '@services/apiClient';
import { config } from '@/config';
import type { TeamSnapshot, TwinResult } from '@appTypes/models';

// ─── Digital twin API ────────────────────────────────────
// Talks to the Vite server plugin (server/twinPlugin.ts), which holds the
// Anthropic key server-side. Both calls fall back to a template if no key.
export const twinApi = {
  draftIntro: (payload: { stuckName: string; helperName: string; reason: string }): Promise<TwinResult> =>
    apiClient.post<TwinResult>(`${config.twinApiUrl}/intro`, payload),

  ask: (question: string, snapshot: TeamSnapshot): Promise<TwinResult> =>
    apiClient.post<TwinResult>(`${config.twinApiUrl}/ask`, { question, snapshot }),
};
