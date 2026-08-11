import React, { useState } from 'react';
import type { OneOnOnePrep } from '@ropeteam/contracts';
import type { AnalyticsDataSource } from './data-source.js';
import { IconCoffee, IconSpinner } from './icons.js';

/**
 * 1:1 prep, built from the member's own words rather than from charts about
 * them. Opening a 1:1 with "your closure rate dropped" starts an interrogation;
 * opening with "you mentioned the deploy was fighting you" starts a
 * conversation, and only one of those is worth having.
 *
 * Loaded on demand — a manager wants this before a specific meeting, not on
 * every page view, and generating it costs a model call.
 */
export const OneOnOneCard: React.FC<{
  dataSource: AnalyticsDataSource;
  memberId: string;
  memberName?: string;
  from?: string;
  windowLabel: string;
}> = ({ dataSource, memberId, memberName, from, windowLabel }) => {
  const [prep, setPrep] = useState<OneOnOnePrep | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'empty' | 'error'>('idle');

  const load = (): void => {
    if (!memberId) {
      setState('empty');
      return;
    }
    setState('loading');
    setPrep(null);
    dataSource
      .getPrep({ memberId, ...(from ? { from } : {}), window: windowLabel })
      .then((res) => {
        if (
          !res ||
          (!res.opener &&
            res.wins.length === 0 &&
            res.blockers.length === 0 &&
            res.questions.length === 0)
        ) {
          setState('empty');
          return;
        }
        setPrep(res);
        setState('done');
      })
      .catch(() => setState('error'));
  };

  const first = (memberName ?? '').trim().split(/\s+/)[0];

  return (
    <section className="rt-ana-card rt-ana-glass rt-ana-oo">
      <div className="rt-ana-card-head">
        <div>
          <p className="rt-ana-eyebrow">1:1 prep</p>
          <p className="rt-ana-oo-sub rt-ana-lab-rg rt-ana-tm">
            What to open with, in {first ? `${first}’s` : 'their'} own words
          </p>
        </div>
        {state !== 'loading' && (
          <button type="button" onClick={load} className="rt-ana-prepare rt-ana-lab-md">
            <IconCoffee size={12} /> {state === 'idle' ? 'Prepare' : 'Prepare again'}
          </button>
        )}
      </div>

      {state === 'loading' && (
        <p className="rt-ana-statusline rt-ana-p3 rt-ana-ts" role="status">
          <IconSpinner size={14} className="rt-ana-primary" /> Reading their check-ins…
        </p>
      )}

      {state === 'error' && (
        <p className="rt-ana-p3 rt-ana-ts">Couldn’t put together the prep right now.</p>
      )}

      {state === 'empty' && (
        <p className="rt-ana-p3 rt-ana-ts">
          Nothing to prepare from yet — this fills in once they’ve logged a few check-ins.
        </p>
      )}

      {state === 'done' && prep && (
        <div className="rt-ana-oo-body">
          {prep.opener && <p className="rt-ana-p3 rt-ana-tp">{prep.opener}</p>}
          {prep.wins.length > 0 && (
            <div>
              <p className="rt-ana-lab-md is-good">Worth acknowledging</p>
              <ul className="rt-ana-list rt-ana-p3 rt-ana-ts">
                {prep.wins.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          {prep.blockers.length > 0 && (
            <div>
              <p className="rt-ana-lab-md is-bad">In their way</p>
              <ul className="rt-ana-list rt-ana-p3 rt-ana-ts">
                {prep.blockers.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            </div>
          )}
          {prep.questions.length > 0 && (
            <div>
              <p className="rt-ana-lab-md rt-ana-ts">Worth asking</p>
              <ul className="rt-ana-list rt-ana-p3 rt-ana-ts">
                {prep.questions.map((q, i) => (
                  <li key={i}>{q}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="rt-ana-lab-rg rt-ana-td">
            Built from their check-ins and calls — never a performance readout.
          </p>
        </div>
      )}
    </section>
  );
};

export default OneOnOneCard;
