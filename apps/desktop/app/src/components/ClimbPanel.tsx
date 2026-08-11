import React, { useMemo } from 'react';
import { useTeamSnapshot } from '../lib/use-team-snapshot';
import { belayStatus, closurePct, displayIdentity } from '../lib/devshape';

// Faithful port of the web's ClimbFloors: numbered rail with a dashed
// connector, avatar chips inside a framed well, two-column Needs attention.

const FLOORS = [
  { key: 'verifying', n: 4, name: 'Verifying', desc: 'Reviews and confirms AI output before it ships' },
  { key: 'orchestrating', n: 3, name: 'Orchestrating', desc: 'Runs multiple agents or workflows at once' },
  { key: 'delegating', n: 2, name: 'Delegating', desc: 'Hands off well-scoped tasks end to end' },
  { key: 'asking', n: 1, name: 'Asking', desc: 'Asks direct questions, one step at a time' },
];

export default function ClimbPanel({ goto, myId }: { goto?: (mode: string, arg?: any, tab?: string) => void; myId?: string }) {
  const { team } = useTeamSnapshot();
  const devs = useMemo(() => Object.entries(team || {}).map(([id, d]: [string, any]) => ({ id, ...d })), [team]);
  const byStage = useMemo(() => {
    const m = new Map<string, any[]>(FLOORS.map((f) => [f.key, [] as any[]]));
    for (const d of devs) {
      const st = String(d.signals?.climbStage || '').toLowerCase();
      if (m.has(st)) m.get(st).push(d);
    }
    return m;
  }, [devs]);
  const anySignal = FLOORS.some((f) => byStage.get(f.key).length > 0);
  const needsHelp = useMemo(() => devs.filter((d) => belayStatus(d).blocked), [devs]);

  if (!anySignal) {
    return (
      <section className="clb">
        <h2 className="clb-h">Climb progress</h2>
        <p className="clb-sub">No climb signal yet — nobody on the roster has a device reporting one.</p>
      </section>
    );
  }
  return (
    <section className="clb">
      <div>
        <h2 className="clb-h">Climb progress</h2>
        <p className="clb-sub">where the org sits on the ladder · coral = needs help</p>
      </div>

      <div className="clb-floors">
        {FLOORS.map((f, i) => {
          const ppl = byStage.get(f.key);
          const last = i === FLOORS.length - 1;
          return (
            <div key={f.key} className="clb-floor">
              <div className="clb-railcol">
                <span className="clb-num">{f.n}</span>
                {!last && <span className="clb-line" />}
              </div>
              <div className="clb-body">
                <div>
                  <h3 className="clb-name">{f.name}</h3>
                  <p className="clb-desc">{f.desc}</p>
                </div>
                {ppl.length === 0 ? (
                  <p className="clb-nobody">Nobody here yet.</p>
                ) : (
                  <div className="clb-well">
                    {ppl.map((d) => {
                      const name = displayIdentity(d).name;
                      return (
                        <button key={d.id} type="button" className="clb-person" title={name}
                          onClick={() => goto && goto('dashboard', d.id, 'teams2')}>
                          <span className={'clb-chip' + (belayStatus(d).blocked ? ' blocked' : '')}>
                            {d.avatarDataUrl
                              ? <img src={d.avatarDataUrl} alt="" />
                              : name.slice(0, 1).toUpperCase()}
                          </span>
                          <span className="clb-first">{name.split(' ')[0]}</span>
                          {d.id === myId && <span className="clb-you">YOU</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {needsHelp.length > 0 && (
        <div className="clb-attn">
          <div className="clb-attn-head">
            <h3 className="clb-name">Needs attention</h3>
            <span className="clb-sub">— reach out privately, never public</span>
          </div>
          <div className="clb-cols">
            <div className="clb-col">
              <h4 className="clb-colh coral">Needs help · {needsHelp.length}</h4>
              {needsHelp.map((d) => {
                const name = displayIdentity(d).name;
                return (
                  <button key={d.id} type="button" className="clb-card" onClick={() => goto && goto('dashboard', d.id, 'teams2')}>
                    <span className="clb-chip sm">
                      {d.avatarDataUrl ? <img src={d.avatarDataUrl} alt="" /> : name.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="clb-card-body">
                      <span className="clb-card-name">{name}</span>
                      <span className="clb-card-reason">{belayStatus(d).reason}</span>
                      <span className="clb-card-closure">{closurePct(d)}% closure</span>
                    </span>
                    <span className="clb-chev">›</span>
                  </button>
                );
              })}
            </div>
            <div className="clb-col">
              <h4 className="clb-colh">Needs input · 0</h4>
              <p className="clb-emptycol">Nobody here.</p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
