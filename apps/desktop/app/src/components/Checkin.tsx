import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic } from 'lucide-react';
import SamiCallEmbed from './SamiCallEmbed';
import { buildCheckinInstructions } from '../lib/sami-instructions';
import { buildActivityBrief } from '../lib/activity-brief';
import { parseRecap, findRecapTurn } from '../lib/parse-recap';

const TYPE_LABEL = { doing: 'Working on', blocker: 'Blocker', win: 'Win', note: 'Done' };

// Daily check-in view. A team member talks to Sami by voice; she runs a short
// standup grounded in their recent work, then closes with a labeled recap that
// we parse and auto-save into Ropeteam's check-in store.
export default function Checkin() {
  const [phase, setPhase] = useState('idle');     // idle | live | done
  const [instructions, setInstructions] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<any[]>([]);
  const [keyPresent, setKeyPresent] = useState<boolean | null>(null);
  const [saved, setSaved] = useState<any[]>([]);          // entries written after the call
  const [preparing, setPreparing] = useState(false);
  const [companionId, setCompanionId] = useState('');
  const [voiceId, setVoiceId] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<any[]>([]);

  useEffect(() => {
    window.tokenAPI.getSettings().then((s) => {
      setKeyPresent(!!(s.napster && s.napster.apiKey));
    }).catch(() => setKeyPresent(false));
  }, []);

  useEffect(() => { transcriptRef.current = transcript; }, [transcript]);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [transcript]);

  const start = useCallback(async () => {
    setPreparing(true);
    try {
      const [settings, payload, checkins] = await Promise.all([
        window.tokenAPI.getSettings(),
        window.tokenAPI.getUsage().catch(() => null),
        window.tokenAPI.listCheckins().catch(() => []),
      ]);
      const memberName = (settings.developerName || payload?.developerName || '').trim();
      const brief = buildActivityBrief(payload, checkins, settings.privateSessionIds);
      setCompanionId((settings.napster?.companionId || '').trim());
      setVoiceId((settings.napster?.voiceId || '').trim());
      setInstructions(buildCheckinInstructions({ memberName, brief }));
      setTranscript([]);
      setSaved([]);
      setPhase('live');
    } finally {
      setPreparing(false);
    }
  }, []);

  const onTranscript = useCallback(({ role, text }: { role: string; text: string }) => {
    setTranscript((prev) => [
      ...prev,
      { id: `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, role, text },
    ]);
  }, []);

  // Hang-up: distill Edo's recap into check-ins and save them, and persist the
  // full call (verbatim transcript + recap) so the manager dashboard can replay
  // it. The transcript save syncs to the backend immediately (best-effort).
  const end = useCallback(async () => {
    const turns = transcriptRef.current;
    const recap = findRecapTurn(turns);
    let entries: { type: string; text: string }[] = [];
    if (recap) {
      const { entries: parsed, matched } = parseRecap(recap);
      if (matched) {
        entries = parsed;
      } else {
        // Fallback: keep the recap as a single note so nothing is lost.
        entries = [{ type: 'note', text: recap.slice(0, 4000) }];
      }
    }
    const written: any[] = [];
    for (const e of entries) {
      try {
        const rec = await window.tokenAPI.addCheckin(e);
        if (rec) written.push(rec);
      } catch { /* ignore individual failures */ }
    }

    // Persist the whole call. Summary = Edo's spoken recap (reused as-is).
    if (turns.length) {
      try {
        await window.tokenAPI.addCheckinCall({
          summary: recap || '',
          transcript: turns.map((t) => ({ role: t.role, text: t.text })),
        });
      } catch { /* persistence is best-effort; the parsed check-ins already saved */ }
    }

    setSaved(written);
    setPhase('done');
  }, []);

  const reset = () => { setPhase('idle'); setTranscript([]); setSaved([]); };

  return (
    <div className="single-col">
      <header className="win-header">
        <div className="wh-title">
          <div className="wh-titlerow"><h1>Daily check-in</h1></div>
          <p>Talk through your standup with Edo — it logs it for you</p>
        </div>
        <div className="status">
          <span className={'live-dot' + (phase === 'live' ? '' : ' off')} />
          {phase === 'live' ? 'On a check-in call' : phase === 'done' ? 'Check-in saved' : 'Ready'}
        </div>
      </header>

      <main className="content">
        {keyPresent === false && phase === 'idle' && (
          <div className="card sami-key-warn">
            <p className="panel-title">Napster API key required</p>
            <p className="panel-sub">
              The voice check-in connects to Edo through the Napster Companion API. Add your
              Napster API key in <b>Settings → Practice call</b> to enable it.
            </p>
          </div>
        )}

        {phase === 'idle' && (
          <section className="card sami-start">
            <div className="sami-start-orb" />
            <p className="panel-title">Start your daily check-in</p>
            <p className="panel-sub" style={{ maxWidth: 480 }}>
              Edo runs a quick standup: what you finished, what you're on today, blockers, and
              wins. It already knows what you've been working on, so just talk. When you hang up,
              your check-in is saved automatically. The call is recorded — the full transcript
              and recap sync to your team right away, so you and your manager can replay it.
            </p>
            <div className="sami-start-actions">
              <button
                className="save-btn dirty"
                onClick={start}
                disabled={keyPresent === false || preparing}
              >
                <Mic size={15} style={{ marginRight: 6, verticalAlign: '-2px' }} />
                {preparing ? 'Preparing…' : 'Start check-in'}
              </button>
            </div>
          </section>
        )}

        {phase === 'live' && (
          <section className="sami-call-layout">
            <div className="sami-call-main">
              <SamiCallEmbed
                instructions={instructions}
                companionId={companionId}
                voiceId={voiceId}
                onEnd={end}
                onTranscript={onTranscript}
                registerHandle={() => {}}
              />
              <p className="sami-hint">Hang up when you're done — your check-in is saved and the recorded call syncs for replay.</p>
            </div>
            <aside className="card sami-transcript">
              <p className="panel-title">Transcript</p>
              <div className="sami-transcript-scroll" ref={scrollRef}>
                {transcript.length === 0 ? (
                  <div className="empty">The conversation will appear here as you talk.</div>
                ) : (
                  transcript.map((m) => (
                    <div key={m.id} className={`sami-turn ${m.role}`}>
                      <span className="sami-turn-who">{m.role === 'user' ? 'You' : 'Edo'}</span>
                      <span className="sami-turn-text">{m.text}</span>
                    </div>
                  ))
                )}
              </div>
            </aside>
          </section>
        )}

        {phase === 'done' && (
          <section className="card sami-start">
            <p className="panel-title">
              {saved.length ? `Saved ${saved.length} check-in${saved.length === 1 ? '' : 's'}` : 'Check-in ended'}
            </p>
            {saved.length ? (
              <div className="checkin-saved-list">
                {saved.map((c) => (
                  <div key={c.id} className={`checkin-saved-row ${c.type}`}>
                    <span className="checkin-saved-type">{TYPE_LABEL[c.type] || c.type}</span>
                    <span className="checkin-saved-text">{c.text}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="panel-sub" style={{ maxWidth: 460 }}>
                Nothing was captured to save this time. You can start again whenever you're ready.
              </p>
            )}
            <div className="sami-start-actions">
              <button className="save-btn" onClick={() => window.tokenAPI.openWindow('activity')}>
                View in Activity
              </button>
              <button className="save-btn dirty" onClick={reset}>New check-in</button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
