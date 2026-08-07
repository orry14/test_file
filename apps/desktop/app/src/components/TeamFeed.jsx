import React, { useMemo, useState } from 'react';
import { AlertTriangle, ChevronRight, GitCommitHorizontal, MessageSquare, Trophy } from 'lucide-react';
import { fmtTokens, fmtUSD } from '../lib/aggregate.js';
import { useShowCost } from '../lib/cost.js';
import { displayIdentity } from '../lib/devshape.js';

/**
 * The whole team's activity in one stream — the desktop twin of the web's
 * Feed page.
 *
 * Deliberately NOT the same thing as "My feed". That view is built from this
 * machine's transcripts and shows raw prompts; this one is built from the
 * synced team snapshot, which carries titles, AI summaries and totals and
 * never a prompt. Two different feeds is why they now have two different
 * names — calling both "Feed" was the confusion this fixes.
 *
 * Costs no extra request: it reads the same snapshot Team analytics and the Climb
 * already poll.
 */

const KIND = {
  session: { Icon: GitCommitHorizontal, cls: 'tf-k-session', label: 'worked on' },
  blocker: { Icon: AlertTriangle, cls: 'tf-k-blocker', label: 'is blocked' },
  win: { Icon: Trophy, cls: 'tf-k-win', label: 'logged a win' },
  checkin: { Icon: MessageSquare, cls: 'tf-k-checkin', label: 'checked in' },
};

const FILTERS = [
  { key: 'all', label: 'Everything' },
  { key: 'blocker', label: 'Blockers' },
  { key: 'win', label: 'Wins' },
  { key: 'session', label: 'Work' },
  { key: 'checkin', label: 'Check-ins' },
];

const fmtWhen = (iso) => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`;
  return new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
};

const fmtSpan = (from, to) => {
  if (!from || !to) return null;
  const mins = Math.round((Date.parse(to) - Date.parse(from)) / 60000);
  if (!Number.isFinite(mins) || mins <= 0) return null;
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  return mins % 60 === 0 ? `${h}h` : `${h}h ${mins % 60}m`;
};

// A hash-like title tells a manager nothing.
const looksLikeGibberish = (title) => {
  const t = (title || '').trim();
  if (!t || /\s/.test(t)) return false;
  const letters = t.replace(/[^a-zA-Z]/g, '');
  if (letters.length < 6) return false;
  return (letters.match(/[aeiou]/gi) || []).length / letters.length < 0.2;
};

export default function TeamFeed({ team, onOpenMember }) {
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(60);
  const [openKey, setOpenKey] = useState(null);
  const showCost = useShowCost();

  const entries = useMemo(() => {
    const out = [];
    for (const [id, dev] of Object.entries(team || {})) {
      const name = (dev.name || dev.email) ? displayIdentity(dev).name : id;
      const initials = dev.initials || name.slice(0, 2).toUpperCase();

      const avatar = dev.avatarDataUrl || null;
      for (const s of dev.sessions || []) {
        const at = s.endedAt || s.startedAt;
        if (!at) continue;
        const raw = (s.title || '').trim();
        const named = Boolean(raw) && !looksLikeGibberish(raw) && !/^(Session|Subagent|Workflow) · /.test(raw);
        const description = (s.description || '').trim();
        out.push({
          key: `s:${id}:${s.sessionId}`,
          kind: 'session',
          at,
          memberId: id,
          memberName: name,
          initials,
          avatar,
          title: named ? raw : description.slice(0, 80) || (s.project ? `something in ${s.project}` : 'a session'),
          // Don't repeat the title as the body.
          summary: named ? description || undefined : undefined,
          project: s.project,
          session: s,
        });
      }

      for (const c of dev.checkins || []) {
        if (!c.ts) continue;
        out.push({
          key: `c:${id}:${c.ts}:${(c.text || '').slice(0, 12)}`,
          kind: c.type === 'blocker' ? 'blocker' : c.type === 'win' ? 'win' : 'checkin',
          at: c.ts,
          memberId: id,
          memberName: name,
          initials,
          avatar,
          title: (c.text || '').trim() || 'checked in',
        });
      }
    }
    const sorted = out.sort((a, b) => b.at.localeCompare(a.at));
    // Same person and title back to back is one effort, not two.
    return sorted.filter(
      (e, i) => i === 0 || e.memberId !== sorted[i - 1].memberId || e.title !== sorted[i - 1].title,
    );
  }, [team]);

  const shown = useMemo(
    () => (filter === 'all' ? entries : entries.filter((e) => e.kind === filter)).slice(0, limit),
    [entries, filter, limit],
  );

  const counts = useMemo(() => {
    const c = { all: entries.length, session: 0, blocker: 0, win: 0, checkin: 0 };
    for (const e of entries) c[e.kind] += 1;
    return c;
  }, [entries]);

  if (!entries.length) {
    return <div className="empty">Nothing from your team yet — activity appears here as people work.</div>;
  }

  return (
    <div className="tf">
      <div className="tf-filters">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={'tf-filter' + (filter === f.key ? ' on' : '')}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
            <span className="tf-filter-n">{counts[f.key]}</span>
          </button>
        ))}
      </div>

      <ol className="tf-list">
        {shown.map((e) => {
          const k = KIND[e.kind];
          const open = openKey === e.key;
          const s = e.session;
          return (
            <li key={e.key} className={'tf-row' + (open ? ' open' : '')}>
              <button
                type="button"
                className="tf-line"
                onClick={() => setOpenKey(open ? null : e.key)}
                aria-expanded={open}
              >
                <k.Icon size={13} className={`tf-icon ${k.cls}`} aria-hidden />
                {e.avatar
                  ? <img className="tf-avatar" src={e.avatar} alt="" />
                  : <span className="tf-avatar tf-avatar-txt">{e.initials}</span>}
                <span
                  className="tf-who"
                  onClick={(ev) => {
                    if (!onOpenMember) return;
                    ev.stopPropagation();
                    onOpenMember(e.memberId);
                  }}
                >
                  {e.memberName}
                </span>
                <span className="tf-verb">{k.label}</span>
                <span className="tf-title">{e.title}</span>
                {e.project && <span className="tf-proj">{e.project}</span>}
                <span className="tf-when">{fmtWhen(e.at)}</span>
                {s && <ChevronRight size={13} className="tf-chev" aria-hidden />}
              </button>

              {open && s && (
                <div className="tf-detail">
                  {e.summary && <p className="tf-summary">{e.summary}</p>}
                  <div className="tf-chips">
                    {fmtSpan(s.startedAt, s.endedAt) && <span className="chip">{fmtSpan(s.startedAt, s.endedAt)}</span>}
                    {s.tokens?.total > 0 && <span className="chip">{fmtTokens(s.tokens.total)} tokens</span>}
                    {/* Cost sits with the work, never on the collapsed line — and
                        only when the member asked to see money at all. */}
                    {showCost && s.costUsd > 0 && <span className="chip">{fmtUSD(s.costUsd)}</span>}
                    {s.project && <span className="chip">{s.project}</span>}
                  </div>
                  {(s.subTasks || []).length > 0 && (
                    <ul className="tf-subtasks">
                      {s.subTasks.slice(0, 8).map((t, i) => (
                        <li key={i}>{typeof t === 'string' ? t : t.summary || t.title || ''}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {entries.length > shown.length && (
        <button type="button" className="tf-more" onClick={() => setLimit((n) => n + 60)}>
          Showing {shown.length} of {entries.length} — show more
        </button>
      )}
    </div>
  );
}
