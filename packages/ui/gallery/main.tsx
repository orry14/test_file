import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ChatPage,
  ClimbField,
  ClimbSurface,
  MemberAnalyticsPage,
  MemberDetailCard,
  MemberWallCard,
  TeamFeed,
  buildClimbSignals,
  devToMemberDetail,
} from '../src';
import {
  analyticsSource,
  chatSource,
  climbMembers,
  climbSource,
  devs,
  devsById,
  digest,
  mountainSrc,
  teamColor,
} from './fixtures';
import './gallery.css';

const FRAMES = [360, 768, 1280];

interface Entry {
  key: string;
  label: string;
  render: () => React.ReactNode;
}

const ChatFrame: React.FC = () => {
  const [threadKey, setThreadKey] = useState('ch-general');
  return (
    <div style={{ height: '100%' }}>
      <ChatPage
        dataSource={chatSource}
        threadKey={threadKey}
        onThreadChange={setThreadKey}
        meId="m1"
        roster={devs.map((d) => ({ id: d.id, name: d.name }))}
      />
    </div>
  );
};

const climbSignals = buildClimbSignals(digest, devsById);

const ENTRIES: Entry[] = [
  {
    key: 'wall-card',
    label: 'MemberWallCard',
    render: () => (
      <div style={{ padding: 16, display: 'grid', gap: 16 }}>
        {devs.slice(0, 3).map((d) => (
          <MemberWallCard key={d.id} dev={d} peers={devs} showCost onOpen={() => {}} />
        ))}
      </div>
    ),
  },
  {
    key: 'analytics',
    label: 'MemberAnalyticsPage',
    render: () => (
      <MemberAnalyticsPage
        memberId="m3"
        memberName="Mira Thomas"
        dataSource={analyticsSource}
        showCost
        canAdjust
        showPrep
        showGenerated
      />
    ),
  },
  {
    key: 'chat',
    label: 'ChatPage',
    render: () => <ChatFrame />,
  },
  {
    key: 'feed',
    label: 'TeamFeed',
    render: () => (
      <div style={{ padding: 16 }}>
        <TeamFeed
          devices={devsById}
          showCost
          onOpenMember={() => {}}
          emptyState={<p>Nothing in the stream yet.</p>}
        />
      </div>
    ),
  },
  {
    key: 'climb-surface',
    label: 'ClimbSurface',
    render: () => (
      <div style={{ padding: 16 }}>
        <ClimbSurface
          members={climbMembers}
          signals={climbSignals}
          dataSource={climbSource}
          colorOf={teamColor}
          mountainSrc={mountainSrc}
          showCost
          deviceCount={devs.length}
          header={
            <div>
              <h1 style={{ margin: 0, fontSize: 20 }}>The Climb</h1>
              <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13 }}>
                Gallery fixtures · {climbMembers.length} members
              </p>
            </div>
          }
          onOpenMember={() => {}}
        />
      </div>
    ),
  },
  {
    key: 'climb-field',
    label: 'ClimbField',
    render: () => (
      <div style={{ padding: 16, height: 620 }}>
        <ClimbField
          members={climbMembers}
          ropeBasis="team"
          visible={{ work: true, team: true, report: true, belay: true }}
          signals={climbSignals}
          colorOf={teamColor}
          mountainSrc={mountainSrc}
          onSelect={() => {}}
        />
      </div>
    ),
  },
  {
    key: 'member-detail',
    label: 'MemberDetailCard',
    render: () => (
      <div style={{ padding: 16 }}>
        <MemberDetailCard
          member={devToMemberDetail(devsById.m5, { team: 'Client' })}
          showCost
          onOpenAnalytics={() => {}}
          onClose={() => {}}
        />
      </div>
    ),
  },
];

const Gallery: React.FC = () => {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [selected, setSelected] = useState(ENTRIES[0].key);
  const entry = useMemo(() => ENTRIES.find((e) => e.key === selected) ?? ENTRIES[0], [selected]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  return (
    <div style={{ display: 'flex', height: '100vh', overflow: 'hidden' }}>
      <nav
        style={{
          width: 220,
          flexShrink: 0,
          borderRight: '1px solid var(--border)',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}
      >
        <p style={{ margin: '0 0 4px', fontSize: 11, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
          Ropeteam UI
        </p>
        {ENTRIES.map((e) => (
          <button
            key={e.key}
            onClick={() => setSelected(e.key)}
            style={{
              textAlign: 'left',
              padding: '7px 10px',
              borderRadius: 8,
              border: '1px solid transparent',
              cursor: 'pointer',
              font: 'inherit',
              fontSize: 13,
              color: e.key === selected ? 'var(--text)' : 'var(--text-secondary)',
              background: e.key === selected ? 'var(--surface)' : 'transparent',
              borderColor: e.key === selected ? 'var(--border)' : 'transparent',
            }}
          >
            {e.label}
          </button>
        ))}
        <div style={{ marginTop: 'auto' }}>
          <button
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            style={{
              width: '100%',
              padding: '8px 10px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              cursor: 'pointer',
              font: 'inherit',
              fontSize: 13,
              color: 'var(--text)',
              background: 'var(--surface)',
            }}
          >
            {theme === 'dark' ? 'Switch to light' : 'Switch to dark'}
          </button>
        </div>
      </nav>
      <main style={{ flex: 1, overflow: 'auto', padding: 20, whiteSpace: 'nowrap' }}>
        {FRAMES.map((w) => (
          <div
            key={`${entry.key}-${w}`}
            style={{ display: 'inline-block', verticalAlign: 'top', marginRight: 24, whiteSpace: 'normal' }}
          >
            <p style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--text-muted)' }}>{w}px</p>
            <div
              style={{
                width: w,
                height: 780,
                overflow: 'auto',
                border: '1px solid var(--border)',
                borderRadius: 12,
                background: 'var(--bg)',
              }}
            >
              {entry.render()}
            </div>
          </div>
        ))}
      </main>
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Gallery />
  </React.StrictMode>,
);
