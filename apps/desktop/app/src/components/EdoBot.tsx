import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, X, Phone } from 'lucide-react';
import SamiCallEmbed, { isToolPayload } from './SamiCallEmbed';
import { buildCheckinInstructions } from '../lib/sami-instructions';
import { buildActivityBrief } from '../lib/activity-brief';
import { parseRecap, findRecapTurn } from '../lib/parse-recap';
import avatarImg from '../assets/edo-avatar.jpg';

// Edo — the always-available check-in bot. A floating avatar button sits on
// every page; opening it shows a chat window with Edo's avatar on top and the
// conversation history below. Starting a call swaps the avatar photo for the
// live avatar video (Napster SDK); Edo greets, runs a quick standup, and the
// turns stream into the same history, which persists across the session and
// re-seeds from the last saved call so the window is never empty.

let turnSeq = 0;
const mkTurn = (role: string, text: string) => ({ id: `t${Date.now()}-${turnSeq++}`, role, text });

export default function EdoBot() {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState('idle');      // idle | live
  const [ctx, setCtx] = useState<any>(null);
  const [keyPresent, setKeyPresent] = useState<boolean | null>(null);
  const [instructions, setInstructions] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [history, setHistory] = useState<any[]>([]);       // display turns (persisted)
  const [muted, setMuted] = useState(false);
  const [callStatus, setCallStatus] = useState('preparing');
  const [loadedHistory, setLoadedHistory] = useState(false);

  const transcriptRef = useRef<any[]>([]);                 // current call's turns, for saving
  const callStartRef = useRef<string | null>(null);                // ISO ts — finalizeCall filters server saves by it
  const callHandleRef = useRef<any>(null);               // { setMuted, hangup } from SamiCallEmbed
  const scrollRef = useRef<HTMLDivElement>(null);

  const registerCallHandle = useCallback((h: any) => { callHandleRef.current = h; }, []);

  // Pull context + seed the chat with the last saved conversation, so opening
  // the window shows history rather than a blank panel.
  const loadContext = useCallback(async () => {
    const [settings, payload, checkins, calls] = await Promise.all([
      window.tokenAPI.getSettings(),
      window.tokenAPI.getUsage().catch(() => null),
      window.tokenAPI.listCheckins().catch(() => []),
      window.tokenAPI.listCheckinCalls?.().catch(() => []) ?? [],
    ]);
    setKeyPresent(!!(settings.napster && settings.napster.apiKey));
    const memberName = (settings.developerName || payload?.developerName || '').trim();
    const last = calls && calls.length ? calls[0] : null;
    setCtx({
      memberName,
      brief: buildActivityBrief(payload, checkins, settings.privateSessionIds),
      companionId: (settings.napster?.companionId || '').trim(),
      voiceId: (settings.napster?.voiceId || '').trim(),
      firstTime: !last,
      lastCall: last ? last.summary : '',
    });
    if (!loadedHistory) {
      const seed = last && Array.isArray(last.transcript)
        ? last.transcript.filter((t: any) => !isToolPayload(t.text)).map((t: any) => mkTurn(t.role, t.text))
        : [];
      setHistory(seed);
      setLoadedHistory(true);
    }
  }, [loadedHistory]);

  useEffect(() => {
    if (open && phase === 'idle') loadContext().catch(() => setKeyPresent(false));
  }, [open, phase, loadContext]);

  // Keep the chat scrolled to the newest turn.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [history, open]);

  const start = useCallback(() => {
    setPreparing(true);
    try {
      const c = ctx || {};
      transcriptRef.current = [];
      callStartRef.current = new Date().toISOString();
      setMuted(false);
      setInstructions(buildCheckinInstructions({
        memberName: c.memberName,
        brief: c.brief,
        lastCall: c.lastCall,
        firstTime: c.firstTime,
      }));
      // Divider so a new call reads apart from earlier history.
      setHistory((h) => [...h, mkTurn('system', 'New check-in')]);
      setPhase('live');
    } finally {
      setPreparing(false);
    }
  }, [ctx]);

  const onTranscript = useCallback(({ role, text }: { role: string; text: string }) => {
    const turn = mkTurn(role, text);
    transcriptRef.current = [...transcriptRef.current, turn];
    setHistory((h) => [...h, turn]);
  }, []);

  // Hang up: flip the UI back IMMEDIATELY (waiting on the network here left a
  // dead black stage for seconds), then finalize in the background — one IPC
  // persists the transcript, prefers the check-ins Edo's save_checkin tool
  // wrote server-side, and falls back to the recap entries parsed here. The
  // conversation stays on screen as history.
  const end = useCallback(() => {
    const turns = transcriptRef.current;
    const recap = findRecapTurn(turns);
    let entries: { type: string; text: string }[] = [];
    if (recap) {
      const { entries: parsed, matched } = parseRecap(recap);
      entries = matched ? parsed : [{ type: 'note', text: recap.slice(0, 4000) }];
    }
    setPhase('idle');
    if (turns.length) {
      window.tokenAPI.finalizeCheckinCall({
        summary: recap || '',
        transcript: turns.map((t) => ({ role: t.role, text: t.text })),
        entries,
        callStartTs: callStartRef.current,
      }).catch(() => { /* best-effort — locally persisted by main regardless */ });
    }
  }, []);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    callHandleRef.current?.setMuted(next);
  };
  const hangup = () => { callHandleRef.current?.hangup(); };

  // Closing during a live call ends it first (SamiCallEmbed unmount also tears
  // down, but this saves the transcript via end()).
  const close = () => {
    if (phase === 'live') hangup();
    setOpen(false);
  };

  const first = (ctx?.memberName || '').split(' ')[0];
  const greeting = ctx?.firstTime
    ? `Hi${first ? ' ' + first : ''} — I'm Edo. I run a quick daily check-in. Ready when you are.`
    : `Welcome back${first ? ', ' + first : ''}. Want to do today's check-in?`;

  const statusLabel = phase === 'live'
    ? (callStatus === 'live' ? 'On a check-in call'
      : callStatus === 'error' ? 'Connection trouble' : 'Connecting…')
    : 'Daily check-in';

  return (
    <>
      {!open && (
        <button
          type="button"
          className="edobot-fab"
          aria-label="Open your check-in with Edo"
          onClick={() => setOpen(true)}
        >
          <img src={avatarImg} alt="Edo" />
          <span className="edobot-fab-dot" />
        </button>
      )}

      {open && (
        <div className="edobot-panel" role="dialog" aria-label="Check-in with Edo">
          <header className="edobot-head">
            <img className="edobot-head-av" src={avatarImg} alt="" />
            <div className="edobot-head-id">
              <div className="edobot-head-name">Edo</div>
              <div className="edobot-head-sub">{statusLabel}</div>
            </div>
            <button type="button" className="edobot-x" aria-label="Close" onClick={close}>
              <X size={16} />
            </button>
          </header>

          {/* Avatar stage — appears ON TOP of the chat only once a call starts
              (photo held over the connect gap, then live avatar video) */}
          {phase === 'live' && (
            <>
              <div className="edobot-stage">
                <SamiCallEmbed
                  instructions={instructions}
                  companionId={ctx?.companionId}
                  voiceId={ctx?.voiceId}
                  poster={avatarImg}
                  hideControls
                  onEnd={end}
                  onStatus={setCallStatus}
                  onTranscript={onTranscript}
                  registerHandle={registerCallHandle}
                />
              </div>

              {/* Call controls in our own DOM so they're always clickable */}
              <div className="edobot-callbar">
                <span className={'edobot-livedot' + (callStatus === 'live' ? '' : ' off')} />
                <span className="edobot-callbar-label">
                  {callStatus === 'live' ? 'Listening…' : 'Connecting…'}
                </span>
                <div className="edobot-callbar-spacer" />
                <button
                  type="button"
                  className="edobot-ctrl"
                  aria-label={muted ? 'Unmute' : 'Mute'}
                  onClick={toggleMute}
                >
                  {muted ? <MicOff size={15} /> : <Mic size={15} />}
                </button>
                <button
                  type="button"
                  className="edobot-ctrl danger"
                  aria-label="End call"
                  onClick={hangup}
                >
                  <Phone size={15} style={{ transform: 'rotate(135deg)' }} />
                </button>
              </div>
            </>
          )}

          {/* Chat window — always visible; shows history and live turns */}
          <div className="edobot-chat" ref={scrollRef}>
            {history.length === 0 ? (
              <div className="edobot-turn assistant">
                <span className="edobot-turn-text">{greeting}</span>
              </div>
            ) : (
              history.map((t) =>
                t.role === 'system' ? (
                  <div key={t.id} className="edobot-divider"><span>{t.text}</span></div>
                ) : (
                  <div key={t.id} className={`edobot-turn ${t.role === 'user' ? 'user' : 'assistant'}`}>
                    <span className="edobot-turn-who">{t.role === 'user' ? 'You' : 'Edo'}</span>
                    <span className="edobot-turn-text">{t.text}</span>
                  </div>
                )
              )
            )}
          </div>

          {/* Footer — Start the check-in call (idle only) */}
          {phase === 'idle' && (
            <footer className="edobot-foot">
              {keyPresent === false ? (
                <p className="edobot-note">
                  Add your Napster API key in <b>Settings</b> to start voice check-ins.
                </p>
              ) : (
                <button
                  className="edobot-start"
                  onClick={start}
                  disabled={keyPresent !== true || preparing}
                >
                  <Mic size={15} />
                  {preparing ? 'Preparing…' : ctx?.firstTime ? 'Say hi to Edo' : 'Start check-in'}
                </button>
              )}
            </footer>
          )}
        </div>
      )}
    </>
  );
}
