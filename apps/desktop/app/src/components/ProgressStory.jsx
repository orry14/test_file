// ProgressStory — a manager-facing "Individual Progress Story" for one person
// over a chosen time window. Self-contained and drop-in: give it a `dev` (the
// same person/snapshot object DevCard and MemberDetail already use) and it owns
// everything else — the timeframe selector, the request, and rendering.
//
//   <ProgressStory dev={dev} />                       // owns its own timeframe
//   <ProgressStory dev={dev} windowKey={win} />       // host page drives it
//
// The narrative is generated SERVER-SIDE: the app sends only the member id +
// window; the API assembles the evidence from its own per-member snapshot, runs
// the LLM (its key never leaves the server), caches the result, and returns the
// finished text. Nothing about other members' data is needed on this machine.
import React, { useEffect, useRef, useState } from 'react';
import { WINDOWS, windowStart } from '../lib/aggregate.js';
import ShotStrip from './ShotStrip.jsx';

// The story's timeframe chips use the SAME window set as the app-wide analytics
// views (WINDOWS in lib/aggregate.js) — Today / This Week / This Month /
// Quarter / Year / All Time — so a manager sees one consistent filter whether
// they're on the analytics page or a member's card. `windowStart(key)` gives a
// local-midnight-anchored start, stable within a day (keeps the per-(member,
// window) server cache hitting instead of churning). Note the backend keeps
// ~50 recent sessions per member, so the long ranges reflect recent history
// rather than a complete record.
const DEFAULT_WINDOW = 'week';

// Cycled while generating, so the wait reads as active work rather than a stall.
const LOADING_PHRASES = [
  'Reading check-ins',
  'Reviewing recent sessions',
  'Weighing what matters',
  'Writing the summary',
];

function personNameOf(dev) {
  return (dev?.name || dev?.developerName || '').trim();
}

// Short "Mon D, h:mm AM" stamp for when the story was generated.
function fmtWhen(iso) {
  const t = Date.parse(iso || '');
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  return (
    d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) +
    ', ' +
    d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  );
}

// The member's own machine now generates the story (on their Claude) and pushes
// it; a manager only reads the cached result. So it can lag newer work — surface
// that plainly rather than implying it's live. True when the member has activity
// after the story was generated.
function isStale(dev, createdAt) {
  const last = Date.parse(dev?.lastActivity || '');
  const made = Date.parse(createdAt || '');
  return !Number.isNaN(last) && !Number.isNaN(made) && last > made;
}

// Stories are generated on the member's OWN machine, so a manager only ever
// sees a fresh one while that member is around. When they're inactive we still
// show their last story — but say so plainly, so the manager reads it as "as of
// when they were last working," not live. `status: 'away'` is the server's
// presence verdict (no activity in ~2h); fall back to a lastActivity age check.
function isInactive(dev) {
  if (dev?.status === 'away') return true;
  const last = Date.parse(dev?.lastActivity || '');
  if (Number.isNaN(last)) return false;
  return Date.now() - last > 2 * 60 * 60 * 1000; // >2h since last activity
}

// Diagnostic: the member's story-generator health, reported on their heartbeat.
// Lets a manager see WHY a member's stories aren't appearing (no Claude CLI,
// an error, hasn't run) without touching their machine. Returns { text, warn }
// or null when the member is on an old build (no storyGen sent yet).
function genStatus(dev) {
  const sg = dev?.storyGen;
  if (!sg) return null;
  if (sg.binary === 'missing') {
    return { warn: true, text: 'their Claude CLI wasn’t found — stories can’t generate on their machine' };
  }
  if (typeof sg.lastOutcome === 'string' && sg.lastOutcome.startsWith('err:')) {
    return { warn: true, text: `generator error — ${sg.lastOutcome.slice(4)}` };
  }
  if (!sg.lastAt) return { warn: false, text: 'generator ready · hasn’t run yet' };
  const mins = Math.round((Date.now() - sg.lastAt) / 60000);
  return { warn: false, text: `generator ok · last ran ${mins <= 0 ? 'just now' : `${mins}m ago`}` };
}

function friendlyErr(raw) {
  const s = String(raw || '');
  if (/503/.test(s)) return 'Story generation is unavailable — the AI key is not configured on the server yet.';
  if (/422/.test(s)) return 'Not enough activity in this timeframe to write a summary.';
  if (/403/.test(s)) return 'You do not have access to this member’s summary.';
  if (/not enrolled|sync disabled/i.test(s)) return 'Enable sync / enroll this device to generate summaries.';
  return 'Could not generate the summary. ' + s;
}

// `hostWindow` ({ from: ISO, label }) lets a host page drive the timeframe from
// its OWN filter (e.g. the individual-analytics view). When present the story's
// own chips are hidden and it summarizes exactly the host's selected window.
export default function ProgressStory({ dev, windowKey, onWindowChange, hostWindow }) {
  const [win, setWin] = useState(windowKey || DEFAULT_WINDOW);
  const [text, setText] = useState('');
  const [revealed, setRevealed] = useState(0); // chars shown so far (typewriter)
  const [phase, setPhase] = useState(0); // which loading phrase is showing
  const [status, setStatus] = useState('idle'); // idle | loading | done | error
  const [error, setError] = useState('');
  const [meta, setMeta] = useState(null); // { createdAt, model } of the shown story
  const [nonce, setNonce] = useState(0); // bump to force a fresh regeneration
  // The request currently owning the UI; a late response from a superseded run
  // (timeframe changed mid-flight) is ignored.
  const runRef = useRef(0);

  const devId = dev?.id || '';

  // Effective timeframe: a host-driven window wins; otherwise the story's own
  // chip selection. `from` is midnight-anchored either way, so it's stable
  // within a day (keeps the server cache hitting instead of churning).
  const hosted = !!(hostWindow && hostWindow.from);
  const ownWin = WINDOWS.find((x) => x.key === win) || WINDOWS[1];
  const effFrom = hosted ? hostWindow.from : windowStart(win).toISOString();
  const effLabel = hosted ? (hostWindow.label || 'the selected period') : ownWin.label;

  // Let a host page drive the timeframe if it wants to.
  useEffect(() => {
    if (windowKey && windowKey !== win) setWin(windowKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowKey]);

  // (Re)generate whenever the person or timeframe changes, or on Regenerate.
  useEffect(() => {
    if (!devId || !window.tokenAPI?.generateStory) { setStatus('idle'); return; }
    const myRun = ++runRef.current;
    setText(''); setError(''); setMeta(null); setStatus('loading');
    window.tokenAPI.generateStory({
      devId,
      from: effFrom,
      window: effLabel,
      refresh: nonce > 0,
    }).then((res) => {
      if (runRef.current !== myRun) return; // superseded
      if (res?.error) { setError(friendlyErr(res.error)); setStatus('error'); return; }
      // The member's own device generates + pushes stories; if it hasn't yet
      // (offline / not generated for this window), there's simply nothing to
      // show — a neutral state, not an error.
      if (res?.notGenerated) { setStatus('empty'); return; }
      const narrative = (res?.story?.narrative || '').trim();
      if (!narrative) { setError(friendlyErr('empty')); setStatus('error'); return; }
      setText(narrative);
      setMeta({ createdAt: res?.story?.createdAt || '', model: res?.story?.model || '' });
      setStatus('done');
    }).catch((e) => {
      if (runRef.current !== myRun) return;
      setError(friendlyErr(String(e?.message || e))); setStatus('error');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devId, effFrom, nonce]);

  // Typewriter reveal — same feel as the DevCard's live line: type WORD by word
  // (~26ms/word) with the green cursor bumper. Slices the original text so
  // paragraph breaks are preserved. Purely presentational; the text is already
  // complete, this just paces the reveal.
  useEffect(() => {
    if (status !== 'done' || !text) { setRevealed(0); return; }
    const ends = [];
    const re = /\S+/g;
    let m;
    while ((m = re.exec(text))) ends.push(m.index + m[0].length);
    setRevealed(0);
    let i = 0;
    const id = setInterval(() => {
      i += 1;
      setRevealed(i >= ends.length ? text.length : ends[i - 1]);
      if (i >= ends.length) clearInterval(id);
    }, 26);
    return () => clearInterval(id);
  }, [text, status]);

  // Cycle the "thinking" phrases while generating.
  useEffect(() => {
    if (status !== 'loading') { setPhase(0); return; }
    const id = setInterval(() => setPhase((p) => (p + 1) % LOADING_PHRASES.length), 1400);
    return () => clearInterval(id);
  }, [status]);

  const busy = status === 'loading';
  const typing = status === 'done' && revealed < text.length;
  const gen = genStatus(dev); // generator-health diagnostic (null on old builds)
  const pickWindow = (key) => { setWin(key); onWindowChange?.(key); };
  const regenerate = () => setNonce((n) => n + 1);

  return (
    <section className="md-sec progress-story">
      <div className="ps-head">
        <div className="md-sec-title">Progress story{hosted ? ` · ${effLabel}` : ''}</div>
        {!hosted && (
          <div className="ps-windows" role="tablist" aria-label="Timeframe">
            {WINDOWS.map((w) => (
              <button
                key={w.key}
                className={'ps-win' + (w.key === win ? ' is-active' : '')}
                onClick={() => pickWindow(w.key)}
                disabled={busy && w.key === win}
              >
                {w.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="ps-body">
        {busy && (
          <p className="ps-status ps-loading">
            <span className="ps-shimmer">{LOADING_PHRASES[phase]}</span>
            <span className="ps-dots" aria-hidden="true" />
            <span className="sp-cursor" aria-hidden="true" />
          </p>
        )}
        {status === 'error' && <p className="ps-status ps-error">{error}</p>}
        {status === 'empty' && (
          <p className="ps-status">
            No story generated yet for this timeframe — it appears automatically once this
            member’s app has produced one.
          </p>
        )}
        {status === 'done' && text && (() => {
          // Reveal only what's been "typed" so far. The model returns a headline
          // on the first line, a blank line, then the body — render the headline
          // distinctly and park the green caret at the current end.
          const shown = text.slice(0, revealed);
          const [headline, ...rest] = shown.split(/\n\s*\n/);
          const body = rest.join('\n\n');
          const caret = <span className="sp-cursor" aria-hidden="true" />;
          return (
            <div className="ps-story">
              <p className="ps-headline">{headline}{typing && !body && caret}</p>
              {body && <p className="ps-text">{body}{typing && caret}</p>}
            </div>
          );
        })()}

        {/* Build screenshots from the sessions this window covers — the story
            says what happened, the shots show what it looked like. */}
        {status === 'done' && (() => {
          const strip = ((dev && dev.sessions) || [])
            .filter((s) => s.shot && (s.shot.ts || '') >= effFrom)
            .map((s) => ({ ...s.shot, sessionId: s.sessionId }))
            .sort((a, b) => (b.ts || '').localeCompare(a.ts || ''))
            .slice(0, 4);
          return <ShotStrip shots={strip} />;
        })()}
      </div>

      {(status === 'done' || status === 'error' || status === 'empty') && (
        <div className="ps-foot">
          <button className="ps-regen" onClick={regenerate} disabled={busy}>Regenerate</button>
          <span className="ps-note">
            {status === 'done' && meta?.createdAt ? (
              <>
                {`Generated ${fmtWhen(meta.createdAt)}`}
                {isInactive(dev) ? (
                  // Inactive member: this is their last story from when they were
                  // working — say so, and don't also nag about "newer activity".
                  <span className="ps-stale"> · {personNameOf(dev) || 'member'} inactive — last story while active</span>
                ) : isStale(dev, meta.createdAt) ? (
                  <span className="ps-stale"> · newer activity not yet reflected</span>
                ) : null}
                {' · for manager review'}
              </>
            ) : (
              'AI-generated from check-ins & session summaries · for manager review'
            )}
          </span>
          {gen && (
            <span className={'ps-note ps-diag' + (gen.warn ? ' ps-error' : '')}>· {gen.text}</span>
          )}
        </div>
      )}
    </section>
  );
}
