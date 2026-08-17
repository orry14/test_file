import React, { useState } from 'react';
import type { DevSnapshot, SessionSummary, TranscriptTurn } from '@ropeteam/contracts';
import { MessageSquareIcon, TerminalIcon } from './icons.js';

/**
 * The work half of a DM timeline: a person's session cards interleaved with
 * the conversation. Cards render from Tier-1 summaries every client already
 * syncs — the expanded conversation is the Tier-2 enhancement, and its
 * absence (org knob off, consent floor, older app) is a quiet note, never an
 * error. Cards NEVER badge or chime; they are rendered data, not messages.
 */

export interface ChatTranscript {
  turns: TranscriptTurn[];
  omittedTurns: number;
}

export type TimelineFilter = 'all' | 'chat' | 'work' | 'docs';

export interface SessionDayGroup {
  /** Local calendar day, e.g. 2026-08-12 — from each session's LAST activity. */
  day: string;
  label: string;
  sessions: SessionSummary[];
  /** Newest last-activity in the group — where the group sorts in the stream. */
  ts: string;
}

const dayKeyOf = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const dayLabelOf = (iso: string): string =>
  new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

/** Group a member's sessions by the local day of their LAST activity. */
export function groupSessionsByDay(sessions: SessionSummary[]): SessionDayGroup[] {
  const groups = new Map<string, SessionDayGroup>();
  for (const s of sessions) {
    const at = s.endedAt ?? s.startedAt;
    if (!at) continue;
    const day = dayKeyOf(at);
    let g = groups.get(day);
    if (!g) {
      g = { day, label: dayLabelOf(at), sessions: [], ts: at };
      groups.set(day, g);
    }
    g.sessions.push(s);
    if (at > g.ts) g.ts = at;
  }
  for (const g of groups.values()) {
    g.sessions.sort((a, b) => (b.endedAt ?? b.startedAt ?? '').localeCompare(a.endedAt ?? a.startedAt ?? ''));
  }
  return [...groups.values()].sort((a, b) => a.ts.localeCompare(b.ts));
}

const topProjectOf = (sessions: SessionSummary[]): string | undefined => {
  const counts = new Map<string, number>();
  for (const s of sessions) {
    if (s.project) counts.set(s.project, (counts.get(s.project) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
};

const timeShort = (iso?: string): string =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

// A conversation uploads only after its session has been idle for a spell and
// then rides the next sync batch, so a session that just wrapped may simply
// have nothing stored YET rather than nothing that will ever arrive. We can
// only read the session's own timestamp here — not whether the org syncs
// transcripts at all — so the recent-session copy stays a possibility that
// still names the never-cases (sync off, or predating consent); it must not
// promise an upload the payload gives no basis for. The window is the
// idle-before-sync span plus a batch's grace. The sync timing is untouched.
const RECENT_SESSION_MS = 15 * 60 * 1000;
function endedRecently(session: SessionSummary): boolean {
  const last = session.endedAt ?? session.startedAt;
  const t = last ? new Date(last).getTime() : NaN;
  return Number.isFinite(t) && Date.now() - t < RECENT_SESSION_MS;
}

function TurnRow({ turn }: { turn: TranscriptTurn }): React.ReactElement {
  return (
    <div className="mb-2">
      <span className="flex items-baseline gap-2">
        <span className={`text-[11px] font-semibold ${turn.role === 'user' ? 'text-primary' : 'text-text-secondary'}`}>
          {turn.role === 'user' ? 'They asked' : 'Claude'}
        </span>
        <span className="text-[10.5px] text-text-muted">{timeShort(turn.ts)}</span>
      </span>
      <p className="whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-text-primary">
        {turn.text}
      </p>
    </div>
  );
}

export function SessionCard({
  session,
  onReply,
  onExpand,
  transcript,
  ownerName,
}: {
  session: SessionSummary;
  /** Set in project rooms, where one stream mixes everyone's cards. */
  ownerName?: string;
  /** Opens the session's thread — set only when the surface can reply. */
  onReply?: (session: SessionSummary) => void;
  /** Fetch the conversation; absent = the surface has no transcript door. */
  onExpand?: (session: SessionSummary) => void;
  transcript?: ChatTranscript | 'loading' | 'missing';
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const title = session.title || (session.project ? `Session · ${session.project}` : 'Session');
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && onExpand && transcript === undefined) onExpand(session);
  };
  return (
    <div className="mb-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2">
      <span className="flex min-w-0 items-baseline gap-2">
        <TerminalIcon size={12} className="shrink-0 translate-y-0.5 opacity-60" />
        {ownerName ? (
          <span className="shrink-0 text-[12px] font-[600] text-text-secondary">{ownerName}</span>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-[13px] font-[550] text-text-primary">{title}</span>
        {session.project ? (
          <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-text-secondary">
            {session.project}
          </span>
        ) : null}
        <span className="shrink-0 text-[10.5px] text-text-muted">
          {timeShort(session.endedAt ?? session.startedAt)}
        </span>
      </span>
      {session.description ? (
        <p className="mt-1 line-clamp-2 text-[12px] text-text-secondary" title={session.description}>
          {session.description}
        </p>
      ) : null}
      <span className="mt-1.5 flex items-center gap-3">
        {onExpand ? (
          <button
            type="button"
            className="text-[11px] font-semibold text-text-secondary hover:text-text-primary"
            onClick={toggle}
          >
            {open ? 'Hide conversation' : 'View conversation'}
          </button>
        ) : null}
        {onReply ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:opacity-80"
            onClick={() => onReply(session)}
          >
            <MessageSquareIcon size={11} /> Reply
          </button>
        ) : null}
      </span>
      {open ? (
        <div className="mt-2 max-h-72 overflow-y-auto rounded-md border border-white/10 bg-white/[0.02] p-2.5">
          {transcript === 'loading' || transcript === undefined ? (
            <p className="text-[12px] text-text-secondary">Loading…</p>
          ) : transcript === 'missing' ? (
            <p className="text-[12px] text-text-secondary">
              {endedRecently(session)
                ? 'This conversation may still be uploading — a session’s turns sync a few minutes after it goes idle. It won’t appear if transcript sync is off for the org, or the session predates their consent.'
                : 'No conversation is stored for this session — transcript sync may be off, or the session predates their consent.'}
            </p>
          ) : (
            <>
              {transcript.omittedTurns > 0 ? (
                <p className="mb-2 text-[11px] italic text-text-muted">
                  {transcript.omittedTurns} earlier turns not shown
                </p>
              ) : null}
              {transcript.turns.map((t) => (
                <TurnRow key={t.uuid} turn={t} />
              ))}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function SessionDayRow({
  group,
  expanded,
  onToggle,
  renderCard,
}: {
  group: SessionDayGroup;
  expanded: boolean;
  onToggle: () => void;
  renderCard: (s: SessionSummary) => React.ReactElement;
}): React.ReactElement {
  const project = topProjectOf(group.sessions);
  const n = group.sessions.length;
  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center gap-2 rounded-lg border border-dashed border-white/10 px-3 py-1.5 text-left hover:bg-white/[0.03]"
      >
        <TerminalIcon size={12} className="opacity-50" />
        <span className="text-[12px] text-text-secondary">
          <span className="font-[600] text-text-primary">
            {n} session{n === 1 ? '' : 's'}
          </span>{' '}
          · {group.label}
          {project ? ` · ${project}` : ''}
        </span>
        <span className="ml-auto text-[11px] text-text-muted">{expanded ? 'collapse' : 'expand'}</span>
      </button>
      {expanded ? <div className="mt-2 pl-1">{group.sessions.map(renderCard)}</div> : null}
    </div>
  );
}

/**
 * The DM top strip — the only presence vocabulary on this surface. DevStatus
 * plus what they are on right now; no money, ever, on a chat surface.
 */
export function PeerStrip({ peer }: { peer: DevSnapshot }): React.ReactElement {
  const dot =
    peer.status === 'active' ? 'bg-emerald-500' : peer.status === 'idle' ? 'bg-amber-400' : 'bg-white/25';
  const today = peer.windows?.today;
  return (
    <div className="flex min-w-0 items-center gap-2.5 border-b border-white/10 bg-white/[0.02] px-5 py-1.5">
      <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
      <span className="min-w-0 truncate text-[12px] text-text-secondary">
        {peer.live?.text ? (
          <>
            Right now — {peer.live.text}
            {peer.live.project ? ` (${peer.live.project})` : ''}
          </>
        ) : peer.status === 'active' ? (
          'Working now'
        ) : peer.status === 'idle' ? (
          'Recently active'
        ) : (
          'Away'
        )}
      </span>
      {today && today.prompts > 0 ? (
        <span className="ml-auto shrink-0 text-[11px] text-text-muted">
          today · {today.prompts} prompt{today.prompts === 1 ? '' : 's'}
        </span>
      ) : null}
    </div>
  );
}
