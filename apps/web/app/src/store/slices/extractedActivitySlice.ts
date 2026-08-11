import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { createSelector } from 'reselect';
import type { RootState } from '../store';

/**
 * Extracted activity — items ingested from a member's connected sources
 * (Gmail / Jira / Bitbucket) that surface across the dashboard (Inbox, My day,
 * the heatmap).
 *
 * DEMO-ONLY MOCK: `extractFromSource` fabricates a few plausible items and is
 * dispatched *only* by the Integrations "Extract now" button when the API is in
 * demo mode (real mode never calls it, so real stays empty until a genuine
 * ingestion pipeline lands). Kept fully IN-MEMORY on purpose — no localStorage —
 * so demo-generated items can't bleed into a real-mode session that shares the
 * same browser. Reloading clears them, which is fine for a demo.
 */

export type ExtractSource = 'Gmail' | 'Jira' | 'Bitbucket';

export interface ExtractedItem {
  id: string;
  source: ExtractSource;
  title: string;
  date: string; // ISO date (yyyy-mm-dd) — the day it was "found"
  createdAt: string; // ISO timestamp — stable sort/dedupe key
  done: boolean;
  due?: string; // Gmail/Jira only — human label ("Today", "Fri", …)
  commitCount?: number; // Bitbucket only — commits behind this PR
}

interface ExtractedActivityState {
  itemsByUser: Record<string, ExtractedItem[]>;
}

// One-time cleanup of the old persisted key (this slice no longer uses
// localStorage), so items the previous client-side generator saved don't linger.
try {
  localStorage.removeItem('lead.extractedActivity');
} catch {
  /* storage unavailable — nothing to purge */
}

const initialState: ExtractedActivityState = { itemsByUser: {} };

/* --------------------------------------------------- content generators --- */

const GMAIL_SUBJECTS = [
  'Reply to vendor about SLA renewal',
  'Confirm meeting time with partner team',
  'Follow up on contract redlines',
  'Approve access request from IT',
  'Respond to customer escalation thread',
  'Share Q3 roadmap doc with stakeholders',
  'Flag urgent thread from finance',
  'Review NDA before signing',
  'Send follow-up notes from client call',
  'Forward invoice to accounts payable',
];

const JIRA_TICKETS = [
  'migrate auth to OAuth scopes',
  'vendor SLA ticket triage',
  'blocker alert thresholds',
  'team health scoring pass',
  'fix ingest latency regression',
  'add retry backoff to webhook handler',
  'update onboarding checklist copy',
  'investigate flaky CI job',
  'checkout retry logic follow-up',
  'partner API access scopes',
];

const BITBUCKET_PRS = [
  'checkout retry logic',
  'waveform component refactor',
  'mobile session cache',
  'dashboard status grid',
  'fix memory leak in worker pool',
  'add rate limiting to public API',
  'auth middleware cleanup',
  'ingest pipeline error handling',
];

const DUE_LABELS = ['Today', 'Tomorrow', 'Fri', 'Mon'];

const pick = <T,>(pool: T[]): T => pool[Math.floor(Math.random() * pool.length)];
const today = (): string => new Date().toISOString().slice(0, 10);

const generateOne = (source: ExtractSource, userId: string, index: number): ExtractedItem => {
  const base = {
    id: `${userId}-${source}-${Date.now()}-${index}`,
    source,
    date: today(),
    createdAt: new Date().toISOString(),
    done: false,
  };
  switch (source) {
    case 'Gmail':
      return { ...base, title: pick(GMAIL_SUBJECTS), due: pick(DUE_LABELS) };
    case 'Jira': {
      const num = 100 + Math.floor(Math.random() * 400);
      return { ...base, title: `LEAD-${num} — ${pick(JIRA_TICKETS)}`, due: pick(DUE_LABELS) };
    }
    case 'Bitbucket': {
      const num = 400 + Math.floor(Math.random() * 200);
      return { ...base, title: `PR #${num} — ${pick(BITBUCKET_PRS)}`, commitCount: 1 + Math.floor(Math.random() * 8) };
    }
  }
};

/** 1-3 new items per extraction pass — a real sync never dumps dozens at once. */
const generateBatch = (source: ExtractSource, userId: string): ExtractedItem[] => {
  const count = 1 + Math.floor(Math.random() * 3);
  return Array.from({ length: count }, (_, i) => generateOne(source, userId, i));
};

/* -------------------------------------------------------------- slice ----- */

const extractedActivitySlice = createSlice({
  name: 'extractedActivity',
  initialState,
  reducers: {
    /**
     * Runs one "Extract now" pass for a source — appends 1-3 new items.
     * DEMO-ONLY: the Integrations page dispatches this only in demo mode.
     */
    extractFromSource(state, action: PayloadAction<{ userId: string; source: ExtractSource }>) {
      const { userId, source } = action.payload;
      const batch = generateBatch(source, userId);
      state.itemsByUser[userId] = [...(state.itemsByUser[userId] ?? []), ...batch];
    },
    toggleExtractedItem(state, action: PayloadAction<{ userId: string; itemId: string }>) {
      const { userId, itemId } = action.payload;
      const item = state.itemsByUser[userId]?.find((i) => i.id === itemId);
      if (item) item.done = !item.done;
    },
  },
});

export const { extractFromSource, toggleExtractedItem } = extractedActivitySlice.actions;

const selectExtractedState = (state: RootState) => state.extractedActivity;

const EMPTY_ITEMS: ExtractedItem[] = [];

export const makeSelectExtractedItems = (userId: string | undefined) =>
  createSelector(selectExtractedState, (s) => (userId ? (s.itemsByUser[userId] ?? EMPTY_ITEMS) : EMPTY_ITEMS));

export default extractedActivitySlice.reducer;
