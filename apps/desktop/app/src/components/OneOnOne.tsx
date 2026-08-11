// OneOnOne — 1:1 prep built from the member's own words rather than from charts
// about them. Opening a 1:1 with "your closure rate dropped" starts an
// interrogation; opening with "you mentioned the deploy was fighting you"
// starts a conversation, and only one of those is worth having.
//
// Loaded on demand behind the Prepare button: a manager wants this before a
// specific meeting, not on every page view.
//
//   window.tokenAPI.oneOnOnePrep({ memberId, from, window })
//     -> prep object (.opener, .wins, .blockers, .questions) or null
//
// `null` is the whole failure contract — the IPC layer swallows the reason, so
// an absent prep reads as "nothing to prepare from yet". The error branch below
// only fires when the bridge is missing or the promise rejects.
//
//   <OneOnOne memberId={dev.id} memberName={dev.name} from={iso} windowLabel="this week" />
import React, { useState } from 'react';
import { Coffee } from 'lucide-react';

function firstNameOf(name?: string) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}

// One titled list. Rendered only when it has something in it — an empty
// "Worth asking" heading reads as the model having nothing to say about the
// person, which is not what it means.
function Section({ title, tone, items }: { title: string; tone?: string; items?: string[] }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="oo-sec">
      <p className={'oo-sec-title' + (tone ? ' ' + tone : '')}>{title}</p>
      <ul className="oo-list">
        {items.map((line, i) => <li key={i}>{line}</li>)}
      </ul>
    </div>
  );
}

export default function OneOnOne({ memberId, memberName, from, windowLabel = 'this week' }: { memberId?: string; memberName?: string; from?: string; windowLabel?: string }) {
  const [status, setStatus] = useState('idle'); // idle | loading | done | empty | error
  const [prep, setPrep] = useState<any>(null);

  const load = () => {
    if (!memberId) { setStatus('empty'); return; }
    if (!window.tokenAPI || !window.tokenAPI.oneOnOnePrep) { setStatus('error'); return; }
    setStatus('loading');
    setPrep(null);
    Promise.resolve(window.tokenAPI.oneOnOnePrep({ memberId, from, window: windowLabel }))
      .then((res) => {
        if (res && res.error) { setStatus('error'); return; }
        const wins = (res && res.wins) || [];
        const blockers = (res && res.blockers) || [];
        const questions = (res && res.questions) || [];
        const opener = (res && res.opener) || '';
        if (!opener && wins.length === 0 && blockers.length === 0 && questions.length === 0) {
          setStatus('empty');
          return;
        }
        setPrep({ opener, wins, blockers, questions });
        setStatus('done');
      })
      .catch(() => setStatus('error'));
  };

  const first = firstNameOf(memberName);
  const whose = first ? `${first}’s` : 'their';

  return (
    <section className="card one-on-one">
      <div className="oo-head">
        <div>
          <p className="panel-title">1:1 prep</p>
          <p className="panel-sub oo-sub">What to open with, in {whose} own words · {windowLabel}</p>
        </div>
        {status !== 'loading' && (
          <button type="button" className="oo-prepare" onClick={load}>
            <Coffee size={12} />
            {status === 'idle' ? 'Prepare' : 'Prepare again'}
          </button>
        )}
      </div>

      {status === 'idle' && (
        <p className="ps-status">
          Prepare pulls together the opener, the wins worth naming and what’s in their way.
        </p>
      )}

      {status === 'loading' && (
        <p className="ps-status ps-loading" role="status">
          <span className="ps-shimmer">Reading their check-ins</span>
          <span className="ps-dots" aria-hidden="true" />
        </p>
      )}

      {status === 'error' && (
        <p className="ps-status ps-error">Couldn’t put together the prep right now.</p>
      )}

      {status === 'empty' && (
        <p className="ps-status">
          Nothing to prepare from for {windowLabel} — this fills in once they’ve logged a few
          check-ins.
        </p>
      )}

      {status === 'done' && prep && (
        <div className="oo-body">
          {prep.opener && <p className="oo-opener">{prep.opener}</p>}
          <Section title="Worth acknowledging" tone="good" items={prep.wins} />
          <Section title="In their way" tone="bad" items={prep.blockers} />
          <Section title="Worth asking" items={prep.questions} />
          <p className="oo-foot">
            Built from their check-ins and calls — never a performance readout.
          </p>
        </div>
      )}
    </section>
  );
}
