import React from 'react';
import { Lock, ArrowRight } from 'lucide-react';
import { useTeam } from '@hooks/apiHooks';
import { PageLoader } from '@components/Feedback';
import { Pill, ClimbCurve, PromptMixBar, Sparkline } from '@components/common';
import { CHECKIN, STAGE_TONE } from '@components/Rope/meta';
import { usd, tok, timeAgo } from '@utils/format';
import type { DevSnapshot } from '@appTypes/models';

// The signed-in developer. In a real deploy this resolves from the OIDC
// identity; here it defaults to the fixture record for this machine's user.
const ME_ID = 'dev_janaki';

const Stat: React.FC<{ label: string; value: React.ReactNode; sub?: string }> = ({ label, value, sub }) => (
  <div className="n-card-subtle">
    <div className="n-label-medium text-text-secondary">{label}</div>
    <div className="h-title mt-1" style={{ fontSize: 24 }}>
      {value}
    </div>
    {sub && <div className="n-label-regular text-text-muted mt-0.5">{sub}</div>}
  </div>
);

const Heading: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="eyebrow mt-8 mb-3">{children}</div>
);

export const MyDashboard: React.FC = () => {
  const { data: snapshot, isLoading } = useTeam();
  if (isLoading || !snapshot) return <PageLoader />;

  const me: DevSnapshot = snapshot.team[ME_ID] ?? Object.values(snapshot.team)[0];
  const s = me.signals ?? {};
  const w = me.windows;

  return (
    <>
      <div className="flex items-center gap-3 mb-2">
        <div
          className="w-11 h-11 rounded-full flex items-center justify-center n-h4"
          style={{ background: 'var(--color-primary-bg)', color: 'var(--color-primary-light)' }}
        >
          {me.initials}
        </div>
        <div>
          <div className="eyebrow">My dashboard</div>
          <h2 className="h-title" style={{ fontSize: 24 }}>
            {me.name}
          </h2>
        </div>
      </div>
      <p className="n-p2 text-text-secondary mb-6">
        Only you see this. Trends read against your own history — never shared as a rank.
      </p>

      <div className="grid gap-3 mb-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        <Stat label="Today" value={usd(w.today.cost)} sub={`${tok(w.today.tokens)} tok · ${w.today.prompts} prompts`} />
        <Stat label="This week" value={usd(w.week.cost)} />
        <Stat label="Closure rate" value={`${Math.round((s.closureRate ?? 0) * 100)}%`} />
        <Stat label="Anchors placed" value={s.anchorAdoption ?? 0} sub="reused by teammates" />
      </div>
      <div className="n-card-subtle mt-3">
        <div className="n-label-medium text-text-secondary mb-1">Last 24 hours</div>
        <Sparkline trail={me.trail} tone="pink" />
      </div>

      <Heading>Your climb · asking → verifying</Heading>
      <div className="n-card">
        <ClimbCurve current={s.climbStage} />
        <p className="n-label-regular text-text-secondary mt-3">
          You're currently{' '}
          <Pill tone={s.climbStage ? STAGE_TONE[s.climbStage] : 'neutral'}>{s.climbStage ?? '—'}</Pill>. Growth is
          movement rightward along this curve — celebrated per person, never compared.
        </p>
      </div>

      <Heading>Your judgment basket · §08</Heading>
      <div className="n-card">
        <PromptMixBar mix={s.promptMix} />
        <div className="grid grid-cols-3 gap-2.5 mt-4">
          <Stat label="Leverage ratio" value={(s.leverageRatio ?? 0).toFixed(2)} />
          <Stat label="Prompt-type mix" value={`${Math.round((s.promptMix?.verification ?? 0) * 100)}%`} sub="verification" />
          <Stat label="Retry share" value={`${Math.round((s.promptMix?.retry ?? 0) * 100)}%`} sub="lower is better" />
        </div>
      </div>

      <Heading>Your sessions</Heading>
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
        {(me.sessions ?? []).map((se) =>
          se.private ? (
            <div key={se.sessionId} className="n-card flex items-center gap-2.5 n-p3 text-text-secondary">
              <Lock size={15} className="text-text-muted" /> Private session · hidden from the team
            </div>
          ) : (
            <div key={se.sessionId} className="n-card">
              <div className="flex items-baseline justify-between">
                <span className="n-h4 text-text-primary">{se.title}</span>
                <Pill tone="pink">{usd(se.costUsd)}</Pill>
              </div>
              <p className="n-p3 text-text-secondary mt-2">{se.description}</p>
            </div>
          ),
        )}
      </div>

      {me.checkins?.length ? (
        <>
          <Heading>Your check-ins</Heading>
          <div className="n-card">
            {me.checkins.map((c, i) => {
              const ci = CHECKIN[c.type];
              return (
                <div key={i} className="flex gap-3 py-2.5 border-b border-white/5 last:border-0">
                  <Pill tone={ci.tone}>{ci.label}</Pill>
                  <div>
                    <div className="n-p3 text-text-primary">{c.text}</div>
                    <div className="n-label-regular text-text-muted mt-1">{timeAgo(c.ts)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : null}

      <Heading>What left my machine</Heading>
      <div className="n-card n-p3 text-text-secondary space-y-1">
        {(me.sessions ?? [])
          .filter((se) => !se.private)
          .map((se) => (
            <div key={se.sessionId} className="flex items-center gap-2 py-1">
              <ArrowRight size={14} className="text-text-muted shrink-0" /> {se.title} — title, cost,{' '}
              {(se.subTasks ?? []).length} sub-task summaries
            </div>
          ))}
        <div className="flex items-center gap-2 py-1 text-success">
          <Lock size={14} className="shrink-0" /> Raw transcripts + prompt bodies — never sent (Tier 0)
        </div>
      </div>
    </>
  );
};

export default MyDashboard;
