import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ListChecks } from 'lucide-react';
import { MemberAnalyticsPage, projectChannelKeyFor } from '@ropeteam/ui';
import '@ropeteam/ui/styles/analytics.css';
import { useShowCost } from '../lib/cost';
import { displayIdentity, toDevCardShape } from '../lib/devshape';
import { useTeamSnapshot } from '../lib/use-team-snapshot';
import { WinHeader } from './WinChrome';

// The manager view of one member. The page itself — sections, windows, cards,
// charts — is the shared MemberAnalyticsPage from @ropeteam/ui (the web serves
// the same one at /analytics/:id); this file keeps the desktop chrome
// (WinHeader, back tab) and the adapter that maps the shared page's DataSource
// onto the tokenAPI IPC the app already has.

// Upstream story errors can carry an exit code, a stack, or a message written
// on somebody else's laptop. None of that belongs on a manager's screen, so
// the raw value picks a fixed sentence and is never interpolated into one.
function friendlyErr(raw: unknown) {
  const s = String(raw || '');
  if (/503/.test(s)) return 'Summaries aren’t available right now — try again shortly.';
  if (/422/.test(s)) return 'Not enough activity in this timeframe to write a summary.';
  if (/403/.test(s)) return 'You do not have access to this summary.';
  if (/not enrolled|sync disabled/i.test(s)) return 'Turn on sharing for this device to generate summaries.';
  return 'Couldn’t write a summary just now — it will try again.';
}

// Where the back tab can lead, keyed by the nav mode the member was opened
// from (App.jsx passes it as `backTo`). Labels match the side rail.
const BACK_LABELS = {
  team: 'Team analytics',
  overview: 'Overview',
  feed: 'Feed',
  brain: 'The Climb',
  roles: 'Roles',
  teams2: 'Teams',
};

export default function MemberAnalytics({ memberId, goto, backTo, isAdmin, myId, fallbackSnapshot, isManager }: { memberId?: string; goto: (mode: string, arg?: any, tab?: string) => void; backTo?: string; isAdmin?: boolean; myId?: string; fallbackSnapshot?: any; isManager?: boolean }) {
  // Money is one setting, off by default — the shared page reads tokens as the
  // measure of effort and only adds dollars when this is on.
  const showCost = useShowCost();
  const { team, loading, error, refreshedAt, reload } = useTeamSnapshot();
  // A plain member's own card comes from mySnapshot, not the synced team.
  const isSelf =
    !memberId || memberId === myId || (fallbackSnapshot && memberId === fallbackSnapshot.id);
  const [meta, setMeta] = useState<any>(null);
  const [activitiesOpen, setActivitiesOpen] = useState(false);
  // The signed-in org keys the project rooms the Top-projects Docs buttons open.
  const [orgId, setOrgId] = useState('');
  useEffect(() => {
    let alive = true;
    window.tokenAPI?.syncStatus?.()
      .then((s: any) => {
        if (alive && s?.orgId) setOrgId(s.orgId);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // The adapter reads through this ref so the stable dataSource always sees
  // the latest poll; refreshKey (below) is what tells the page to re-read.
  const stateRef = useRef<any>({});
  stateRef.current = { team, fallbackSnapshot, isSelf, myId };

  const dataSource = useMemo(() => ({
    // The team read strips every session's build screenshot — a whole-roster
    // payload can't carry them — so this fetches the member solo to get them
    // back, presigned. Falls back to the team copy until it lands, and stays
    // on it if the server is older than this route.
    getMember: async (id: string) => {
      const cur = stateRef.current;
      let solo: any = null;
      if (id && !cur.isSelf && window.tokenAPI?.syncMemberSnapshot) {
        try {
          const s = await window.tokenAPI.syncMemberSnapshot(id);
          if (s && s.id && !s.error) solo = s;
        } catch { /* the team copy stands in */ }
      }
      const raw = solo || cur.team[id] || (cur.isSelf ? cur.fallbackSnapshot : null);
      return raw ? toDevCardShape(raw) : null;
    },
    // Every member the viewer can currently see, subject included — the pool
    // behind the chart reference lines. The team snapshot already polled
    // carries each one's dailyTrail, so pooling costs no extra request.
    getTeam: async () => {
      const cur = stateRef.current;
      const byId = new Map<string, any>();
      for (const [id, m] of Object.entries<any>(cur.team)) {
        if (m) byId.set(m.id || id, m);
      }
      const selfId = cur.fallbackSnapshot?.id || cur.myId;
      if (cur.fallbackSnapshot && selfId && !byId.has(selfId)) {
        byId.set(selfId, cur.fallbackSnapshot);
      }
      return [...byId.values()];
    },
    getReport: (req: any) => {
      if (!window.tokenAPI?.workReport) return Promise.reject(new Error('Couldn’t load this report right now.'));
      return Promise.resolve(
        window.tokenAPI.workReport({ memberId: req.memberId, from: req.from, window: req.window, date: req.date }),
      ).then((res) => {
        if (res && res.error) throw new Error('Couldn’t load this report right now.');
        return res || null;
      });
    },
    getStory: (req: any) => {
      if (!window.tokenAPI?.generateStory) return Promise.resolve({ kind: 'empty' });
      return Promise.resolve(
        window.tokenAPI.generateStory({ devId: req.memberId, from: req.from, window: req.window, refresh: req.refresh }),
      ).then((res) => {
        if (res?.error) return { kind: 'error', message: friendlyErr(res.error) };
        // The member's own device generates + pushes stories; if it hasn't yet
        // there's simply nothing to show — a neutral state, not an error.
        if (res?.notGenerated) return { kind: 'empty' };
        const narrative = (res?.story?.narrative || '').trim();
        if (!narrative) return { kind: 'error', message: friendlyErr('empty') };
        return { kind: 'done', narrative, createdAt: res?.story?.createdAt || '' };
      }).catch((e) => ({ kind: 'error', message: friendlyErr(String(e?.message || e)) }));
    },
    getPrep: (req: any) => {
      if (!window.tokenAPI?.oneOnOnePrep) return Promise.reject(new Error('no bridge'));
      return Promise.resolve(
        window.tokenAPI.oneOnOnePrep({ memberId: req.memberId, from: req.from, window: req.window }),
      ).then((res) => {
        if (res && res.error) throw new Error('prep failed');
        return res || null;
      });
    },
    adjustItem: (req: any) => {
      if (!window.tokenAPI?.adjustItem) return Promise.reject(new Error('no bridge'));
      return Promise.resolve(
        window.tokenAPI.adjustItem({
          memberId: req.memberId,
          itemTitle: req.itemTitle,
          windowFrom: req.windowFrom,
          impact: req.impact,
        }),
      ).then((res) => {
        // null means the write never landed — the card puts the dots back.
        if (!res || res.error) throw new Error('not saved');
      });
    },
    getTranscriptViews: () => {
      if (!window.tokenAPI?.chatTranscriptViews) return Promise.resolve(null);
      return window.tokenAPI
        .chatTranscriptViews()
        .then((r: any) => (r && Array.isArray(r.views) ? r : null))
        .catch(() => null);
    },
  }), []);

  const dev = meta?.member || null;
  const name = dev ? displayIdentity(dev).name : '';
  const refreshedStr = refreshedAt ? new Date(refreshedAt).toLocaleTimeString() : '—';

  return (
    <div className="single-col">
      {dev ? (
        <WinHeader
          title={`Analytics · ${name}`}
          subtitle="Manager view · this member's usage"
          updatedStr={refreshedStr}
          onRefresh={reload}
          actions={meta?.hasSessions ? (
            <button
              type="button" className="refresh-btn" title="Sessions behind these numbers"
              style={{ display: 'flex', alignItems: 'center', gap: 6 }}
              onClick={() => setActivitiesOpen(true)}
            >
              <ListChecks size={13} /> Activities
            </button>
          ) : null}
        />
      ) : (
        <WinHeader
          title={isSelf ? 'My work' : 'Analytics'}
          subtitle={isSelf ? 'Your report, story and activity' : 'Manager view'}
          live={false}
          updatedStr={loading ? 'Loading…' : 'Not synced yet'}
          onRefresh={reload}
        />
      )}
      {/* No router in Ropeteam (single nav shell) — a tab back to wherever
          they drilled in from stands in for the web's breadcrumb link.
          Overview (the fallback) is manager-only. */}
      {(backTo ? BACK_LABELS[backTo] : isManager) && (
        <nav className="tabs">
          <button className="tab" onClick={() => goto(BACK_LABELS[backTo] ? backTo : 'overview')}>
            ← {BACK_LABELS[backTo] || 'Overview'}
          </button>
        </nav>
      )}
      <main className="content">
        <MemberAnalyticsPage
          memberId={memberId || fallbackSnapshot?.id || ''}
          dataSource={dataSource}
          showCost={showCost}
          canAdjust={!!isAdmin}
          // Only for someone else's page — you don't prep a 1:1 with yourself.
          showPrep={!!isAdmin && !isSelf}
          showWhoViewed={!!isSelf}
          refreshKey={refreshedAt || 0}
          pending={loading}
          activitiesOpen={activitiesOpen}
          onActivitiesOpenChange={setActivitiesOpen}
          loadingLabel={isSelf ? 'Loading your analytics…' : undefined}
          emptySubtitle={
            error ||
            (isSelf
              ? 'Your work appears here as you use Claude Code on this machine. Nothing is estimated in the meantime.'
              : 'Their analytics appear here once they start working. Nothing is estimated in the meantime.')
          }
          onMeta={setMeta}
          onOpenProjectDocs={
            orgId
              ? (project) =>
                  goto('chat', {
                    threadKey: projectChannelKeyFor(orgId, project.trim().toLowerCase()),
                    tab: 'docs',
                  })
              : undefined
          }
        />
      </main>
    </div>
  );
}
