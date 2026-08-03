import React, { useMemo } from 'react';
import { useTeamSnapshot } from '../lib/use-team-snapshot.js';
import { belayStatus, closurePct } from '../lib/devshape.js';

// The web Teams page's "Climb progress" panel: where the org sits on the
// ladder, from the same team snapshot Brain and Team analytics poll.

const FLOORS = [
  { key: 'verifying', n: 4, name: 'Verifying', desc: 'Reviews and confirms AI output before it ships' },
  { key: 'orchestrating', n: 3, name: 'Orchestrating', desc: 'Runs multiple agents or workflows at once' },
  { key: 'delegating', n: 2, name: 'Delegating', desc: 'Hands off well-scoped tasks end to end' },
  { key: 'asking', n: 1, name: 'Asking', desc: 'Asks direct questions, one step at a time' },
];

export default function ClimbPanel({ goto }) {
  const { team } = useTeamSnapshot();
  const devs = useMemo(() => Object.entries(team || {}).map(([id, d]) => ({ id, ...d })), [team]);
  const byStage = useMemo(() => {
    const m = new Map(FLOORS.map((f) => [f.key, []]));
    for (const d of devs) {
      const st = String(d.signals?.climbStage || '').toLowerCase();
      if (m.has(st)) m.get(st).push(d);
    }
    return m;
  }, [devs]);
  const anySignal = FLOORS.some((f) => byStage.get(f.key).length > 0);
  const needsHelp = useMemo(() => devs.filter((d) => belayStatus(d).blocked), [devs]);

  return (
    <div className="ppl-team clb">
      <div className="ppl-team-head">
        <span className="ppl-name">Climb progress</span>
        <span className="ppl-dim">where the org sits on the ladder · coral = needs help</span>
      </div>
      {!anySignal ? (
        <p className="ppl-dim clb-empty">
          No climb signal yet — nobody on the roster has a device reporting one.
        </p>
      ) : (
        <div className="clb-floors">
          {FLOORS.map((f) => {
            const ppl = byStage.get(f.key);
            return (
              <div key={f.key} className="clb-floor">
                <div className="clb-rail"><span className="clb-num">{f.n}</span></div>
                <div className="clb-body">
                  <p className="clb-name">{f.name}</p>
                  <p className="ppl-dim clb-desc">{f.desc}</p>
                  <div className="clb-chips">
                    {ppl.length === 0 && <span className="ppl-dim">Nobody here yet.</span>}
                    {ppl.map((d) => (
                      <button key={d.id} type="button" className="clb-chip" title={d.name}
                        onClick={() => goto && goto('dashboard', d.id)}>
                        {d.avatarDataUrl
                          ? <img src={d.avatarDataUrl} alt="" />
                          : <span>{(d.name || '?').slice(0, 1).toUpperCase()}</span>}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {needsHelp.length > 0 && (
        <div className="clb-attn">
          <p className="clb-attn-h">Needs attention <span className="ppl-dim">— reach out privately, never public</span></p>
          {needsHelp.map((d) => (
            <button key={d.id} type="button" className="clb-attn-row" onClick={() => goto && goto('dashboard', d.id)}>
              <span className="clb-attn-name">{d.name}</span>
              <span className="ppl-dim">{belayStatus(d).reason}</span>
              <span className="ppl-dim">{closurePct(d)}% closure</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
