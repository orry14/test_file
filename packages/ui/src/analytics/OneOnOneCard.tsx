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
    // rt-ana-oo stays as the desktop hook: its sheet pins this card's .glass
    // padding to 20px where the other glass cards step up to 24px at md.
    <section className="rt-ana-oo glass flex flex-col gap-3 rounded-2xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="eyebrow">1:1 prep</p>
          <p className="n-label-regular mt-0.5 text-text-muted">
            What to open with, in {first ? `${first}’s` : 'their'} own words
          </p>
        </div>
        {state !== 'loading' && (
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 n-label-medium text-text-secondary transition-colors hover:bg-white/[0.09] hover:text-text-primary"
          >
            <IconCoffee size={12} /> {state === 'idle' ? 'Prepare' : 'Prepare again'}
          </button>
        )}
      </div>

      {state === 'loading' && (
        <p className="flex items-center gap-2 n-p3 text-text-secondary" role="status">
          <IconSpinner size={14} className="text-primary-light" /> Reading their check-ins…
        </p>
      )}

      {state === 'error' && (
        <p className="n-p3 text-text-secondary">Couldn’t put together the prep right now.</p>
      )}

      {state === 'empty' && (
        <p className="n-p3 text-text-secondary">
          Nothing to prepare from yet — this fills in once they’ve logged a few check-ins.
        </p>
      )}

      {state === 'done' && prep && (
        <div className="flex flex-col gap-3">
          {prep.opener && <p className="n-p3 text-text-primary">{prep.opener}</p>}
          {prep.wins.length > 0 && (
            <div>
              <p className="n-label-medium text-success">Worth acknowledging</p>
              <ul className="mt-1 list-disc space-y-1 pl-4 n-p3 text-text-secondary">
                {prep.wins.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          {prep.blockers.length > 0 && (
            <div>
              <p className="n-label-medium text-error">In their way</p>
              <ul className="mt-1 list-disc space-y-1 pl-4 n-p3 text-text-secondary">
                {prep.blockers.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            </div>
          )}
          {prep.questions.length > 0 && (
            <div>
              <p className="n-label-medium text-text-secondary">Worth asking</p>
              <ul className="mt-1 list-disc space-y-1 pl-4 n-p3 text-text-secondary">
                {prep.questions.map((q, i) => (
                  <li key={i}>{q}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="n-label-regular text-text-dim">
            Built from their check-ins and calls — never a performance readout.
          </p>
        </div>
      )}
    </section>
  );
};

export default OneOnOneCard;
