import React, { useEffect, useMemo, useRef, useState } from 'react';
import { NapsterCompanionApiSdk, DataChannelMessageType } from '@touchcastllc/napster-companion-api';
import { Phone, Mic, MicOff } from 'lucide-react';
import { useRtcMute } from '../lib/use-rtc-mute';
import { SAMI_COMPANION_ID } from '../lib/sami-instructions';

// Sami avatar-video call embed. Connects to the Napster companion via the
// main-process bridge (window.app.napsterCreateConnection), mounts the SDK
// with the rectangle avatar view (Sami's talking-head video), surfaces
// transcript turns, and exposes a reliable mute.
//
// Props:
//   instructions: string  — the system prompt for this call (persona + brief)
//   onEnd(): called when the user hangs up
//   onTranscript({ role, text }): called for each finalized turn
//   registerHandle(handle | null): exposes { speak(text) } to the parent

function stableClientId() {
  const k = 'ropeteam.sami.externalClientId';
  let v = localStorage.getItem(k);
  if (!v) {
    v = `sami_${Math.random().toString(36).slice(2, 14)}`;
    localStorage.setItem(k, v);
  }
  return v.slice(0, 32);
}

function isRateLimit(msg?: string) {
  return /429|RateLimit|Too many requests/i.test(String(msg || ''));
}

function isWsError(msg?: string) {
  return /websocket|ws connection|transport|ice|webrtc/i.test(String(msg || ''));
}

const MAX_WS_RETRIES = 2;

// The platform sometimes emits the model's tool-call arguments as an assistant
// message — raw JSON like {"memberId": …, "done": …} that Edo never said.
// Nothing a person speaks parses as a JSON object, so that's the whole test.
// Exported: EdoBot filters re-seeded history and the web replay filters stored
// calls with the same rule.
export function isToolPayload(text?: string | null) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  if (!t.startsWith('{') || !t.endsWith('}')) return false;
  try {
    const v = JSON.parse(t);
    return v !== null && typeof v === 'object';
  } catch {
    return false;
  }
}

// Hidden priming turn sent once the call connects so the avatar SPEAKS FIRST —
// greets and opens the check-in instead of waiting for the user. Filtered out of
// the visible transcript (it's an instruction, not something the user said).
const GREETING_PROMPT =
  '(You are now connected on the call. Speak first: greet them warmly and ask your first check-in question now.)';

export default function SamiCallEmbed({ instructions, companionId, voiceId, poster, hideControls, onEnd, onStatus, onTranscript, registerHandle }: {
  instructions?: string | null;
  companionId?: string;
  voiceId?: string;
  poster?: string;
  hideControls?: boolean;
  onEnd?: () => void;
  onStatus?: (status: string) => void;
  onTranscript?: (turn: { role: string; text: string }) => void;
  registerHandle?: (handle: { setMuted: (m: boolean) => void; hangup: () => void } | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<any>(null);
  const [status, setStatus] = useState('preparing'); // preparing|connecting|live|error|ended
  const [bootstrapMsg, setBootstrapMsg] = useState('Connecting to Edo…');
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [reconnectTick, setReconnectTick] = useState(0);
  // The SDK reports 'ready' before the avatar video actually paints its first
  // frame, leaving a black gap. Track when the <video> is really playing so we
  // can hold the poster photo over that gap instead of showing black.
  const [videoLive, setVideoLive] = useState(false);
  const wsRetryRef = useRef(0);
  const greetedRef = useRef(false);
  const heardAssistantRef = useRef(false); // any avatar speech yet? gates the greeting retry
  const forceDirectRef = useRef(false);    // after a transport error, bypass the backend token path
  const externalClientId = useMemo(() => stableClientId(), []);

  // Reliable mute — disables audio at the WebRTC sender layer (see hook).
  const { setMuted: applyMute, teardown: teardownRtc } = useRtcMute(true);

  // Expose call controls to the parent (EdoBot renders mute/end in its own DOM,
  // so the buttons are never covered by the SDK's mounted avatar element).
  useEffect(() => {
    registerHandle?.({
      setMuted: (m: boolean) => { setMuted(m); applyMute(m); },
      hangup: () => handleHangup(),
    });
    return () => registerHandle?.(null);
  }, [registerHandle]); // eslint-disable-line react-hooks/exhaustive-deps

  // Surface status to the parent so it can label its own header/controls.
  useEffect(() => { onStatus?.(status); }, [status, onStatus]);

  // Make the avatar SPEAK FIRST — primed when the call actually goes live,
  // not on a fixed delay after init: the new avatar model opens its session
  // noticeably later than the old one, so a timed send could land before the
  // data channel existed and silently vanish (the avatar then only ever
  // answered). One retry fires only if the avatar still hasn't said anything
  // ~4.5s in, so a slow-settling channel can't eat the greeting — and a
  // heard greeting is never double-triggered.
  useEffect(() => {
    if (status !== 'live' || greetedRef.current) return;
    greetedRef.current = true;
    const send = () => {
      try {
        instanceRef.current?.sendCommand({
          type: DataChannelMessageType.SEND_MESSAGE,
          data: { role: 'user', text: GREETING_PROMPT, trigger_response: true },
        });
      } catch (e) { console.warn('[SamiCallEmbed] greeting prime failed', e); }
    };
    const t1 = setTimeout(send, 300);
    const t2 = setTimeout(() => { if (!heardAssistantRef.current) send(); }, 4800);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [status]);

  useEffect(() => {
    let cancelled = false;

    // One connection attempt. On a 429 we retry once after a short pause,
    // since the Napster endpoint rate-limits rapid connects.
    async function openConnection(attempt = 0) {
      const conn = await window.app.napsterCreateConnection({
        companionId: companionId || SAMI_COMPANION_ID,
        externalClientId,
        instructions,
        // Unset = omit, so the companion's own configured voice is used.
        voiceId: voiceId || undefined,
        temperature: 0.7,
        // After a transport failure, bypass the backend omniagent path and
        // connect directly with the bundled key (proven-reachable) — a stale
        // backend token shouldn't strand the call.
        forceDirect: forceDirectRef.current,
      }).catch(async (e) => {
        if (isRateLimit(e?.message) && attempt === 0 && !cancelled) {
          setBootstrapMsg('Edo is busy — retrying in a moment…');
          await new Promise((r) => setTimeout(r, 4000));
          if (cancelled) throw e;
          return openConnection(attempt + 1);
        }
        throw e;
      });
      return conn;
    }

    (async () => {
      try {
        if (!window.app?.napsterCreateConnection) {
          setError('App bridge unavailable.');
          setStatus('error');
          return;
        }

        setStatus('connecting');
        setBootstrapMsg('Connecting…');

        const conn = await openConnection();
        console.log('[SamiCallEmbed] connection ok — token present:', !!conn?.token,
          'token length:', conn?.token ? String(conn.token).length : 0,
          'sessionId:', conn?.sessionId || '(none)');
        if (cancelled || !containerRef.current) return;
        if (!conn?.token) {
          setError('Napster returned no connection token — check the API key/plan.');
          setStatus('error');
          return;
        }

        const instance = await NapsterCompanionApiSdk.init(conn.token, {
          mountContainer: containerRef.current,
          avatarStyle: { view: 'rectangle' },
          features: {
            inactiveTimeout: { enabled: true, duration: 600_000, countdown: 30 },
            disclaimer: { enabled: false },
            // Our poster photo covers the whole connect phase — the SDK's own
            // loader just paints a black "CONNECTING…" screen over it.
            showSDKLoader: { enabled: false },
            waveform: { enabled: true, color: '#ececec' },
          },
          style: { width: '100%', height: '100%', borderRadius: '12px' },
          onReady: () => { if (!cancelled) setStatus('live'); },
          onAvatarReady: (ready: any) => { if (!cancelled && ready) setStatus('live'); },
          onError: (e: any) => {
            if (cancelled) return;
            const emsg = e?.message ?? String(e);
            console.error('[SamiCallEmbed] SDK error:', emsg, e);
            // Auto-retry transient WebSocket/WebRTC transport failures: tear the
            // instance down and reconnect from scratch (fresh token + init).
            if (isWsError(emsg) && wsRetryRef.current < MAX_WS_RETRIES) {
              wsRetryRef.current += 1;
              // Bypass the backend token path on retry — if the failure was a
              // stale/misconfigured backend agent, the direct connection (bundled
              // key) recovers it. If it's a genuine network block, direct fails
              // the same way and we surface the VPN/firewall message below.
              forceDirectRef.current = true;
              console.warn(`[SamiCallEmbed] transport error — reconnecting direct (${wsRetryRef.current}/${MAX_WS_RETRIES})`);
              setStatus('connecting');
              setBootstrapMsg(`Reconnecting… (${wsRetryRef.current}/${MAX_WS_RETRIES})`);
              try { teardownRtc(); } catch {}
              try { instanceRef.current?.destroy(); } catch {}
              instanceRef.current = null;
              setTimeout(() => { if (!cancelled) setReconnectTick((t) => t + 1); }, 2500);
              return;
            }
            setError(isWsError(emsg)
              ? 'Live audio channel failed to connect (WebSocket/WebRTC). This is usually a VPN, firewall, or proxy blocking realtime traffic — try another network.'
              : emsg);
            setStatus('error');
          },
          onData: (msg: any) => {
            if (cancelled) return;
            const ev = msg?.event;
            const data = msg?.data ?? {};
            if (ev === 'transcript' || ev === 'message_received') {
              const role = data?.message?.role === 'user' ? 'user' : 'assistant';
              const text = data?.message?.content ?? data?.transcript ?? '';
              const action = data?.message?.action;
              if (!text) return;
              if (role === 'assistant') heardAssistantRef.current = true;
              if (action && action !== 'completed') return;
              // Never surface the hidden greeting-priming turn as a user message.
              if (role === 'user' && text.trim() === GREETING_PROMPT) return;
              // Tool-call arguments are not speech — keep them out of the
              // bubble AND the recorded transcript (this is the one choke
              // point every turn passes through).
              if (isToolPayload(text)) return;
              onTranscript?.({ role, text });
            }
            if (ev === 'response.audio_transcript.done') {
              const text = data?.transcript ?? data?.text ?? '';
              if (!text) return;
              heardAssistantRef.current = true;
              if (isToolPayload(text)) return;
              onTranscript?.({ role: 'assistant', text });
            }
          },
        });
        if (cancelled) { instance.destroy(); return; }
        instanceRef.current = instance;
        try { instance.clearPosition(); } catch {}
      } catch (e) {
        console.error('[SamiCallEmbed] connect failed:', e?.message ?? e, e);
        if (!cancelled) {
          setError(isRateLimit(e?.message)
            ? 'Edo is rate-limited right now. Wait a minute, then start the check-in again.'
            : (e?.message ?? 'Failed to start call'));
          setStatus('error');
        }
      }
    })();

    return () => {
      cancelled = true;
      try { teardownRtc(); } catch {}
      try { instanceRef.current?.destroy(); } catch {}
      instanceRef.current = null;
    };
  }, [externalClientId, instructions, companionId, voiceId, onTranscript, teardownRtc, reconnectTick]);

  // Connect watchdog — the backstop that guarantees the spinner can never spin
  // forever. If we're still 'connecting'/'preparing' after 35s (fetch layer has
  // its own 20s timeout; the SDK's avatar provisioning can silently never fire
  // onReady/onError), give up and show the actionable error instead of hanging.
  // Re-arms per attempt via reconnectTick so each WS retry gets a fresh window.
  useEffect(() => {
    if (status !== 'connecting' && status !== 'preparing') return;
    const t = setTimeout(() => {
      setError('Couldn’t reach Edo in time — the network may be blocking realtime traffic (VPN, firewall, or proxy). Try another network.');
      setStatus('error');
    }, 35000);
    return () => clearTimeout(t);
  }, [status, reconnectTick]);

  // Hold the poster photo until the avatar video has an ACTUAL painted frame on
  // screen — not merely "playing". `playing`/`timeupdate` fire when playback
  // starts, but the first frame may still be undecoded (black). The precise
  // signal is requestVideoFrameCallback, which fires exactly when a frame is
  // presented; only then do we fade the poster out, so there's no black flash.
  // Re-runs on reconnect (the video element is replaced); a timeout is a safety
  // net so a missed callback can't leave the poster stuck forever.
  useEffect(() => {
    if (!poster) return; // orb path doesn't need this
    setVideoLive(false);
    const el = containerRef.current;
    if (!el) return;

    let video: any = null;
    let rafId = 0;
    const markLive = () => setVideoLive(true);
    const onTime = () => { if (video && video.currentTime > 0 && !video.paused) markLive(); };

    const attach = (v: any) => {
      video = v;
      if (typeof v.requestVideoFrameCallback === 'function') {
        // Fires on the first genuinely-presented frame.
        try { rafId = v.requestVideoFrameCallback(() => markLive()); }
        catch { v.addEventListener('playing', markLive); }
      } else {
        if (v.readyState >= 2 && v.currentTime > 0 && !v.paused) return markLive();
        v.addEventListener('playing', markLive);
        v.addEventListener('timeupdate', onTime);
      }
    };
    const find = () => {
      const v = el.querySelector('video');
      if (v) { attach(v); return true; }
      return false;
    };

    const obs = new MutationObserver(() => { if (find()) obs.disconnect(); });
    if (!find()) obs.observe(el, { childList: true, subtree: true });
    const timeout = setTimeout(markLive, 12000);

    return () => {
      obs.disconnect();
      clearTimeout(timeout);
      if (video) {
        video.removeEventListener('playing', markLive);
        video.removeEventListener('timeupdate', onTime);
        if (rafId && typeof video.cancelVideoFrameCallback === 'function') {
          try { video.cancelVideoFrameCallback(rafId); } catch { /* ignore */ }
        }
      }
    };
  }, [poster, reconnectTick]);

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    applyMute(next);
  }

  // Hang up NOW: stop the SDK and forcibly tear down mic/WebRTC *before* the
  // component unmounts, so it doesn't depend on React cleanup ordering (the
  // mute hook's own cleanup can otherwise clear its track refs first, leaving
  // the call running). Also blocks any pending auto-reconnect.
  function handleHangup() {
    wsRetryRef.current = MAX_WS_RETRIES; // prevent a queued reconnect
    setStatus('ended');
    // Bring the poster photo back over the stage BEFORE tearing the SDK down,
    // so the teardown/unmount gap shows the avatar instead of a black frame.
    setVideoLive(false);
    try { teardownRtc(); } catch {}
    try { instanceRef.current?.destroy(); } catch {}
    instanceRef.current = null;
    onEnd?.();
  }

  return (
    <div className={`sami-embed mode-video status-${status}`}>
      <div className="sami-embed-stage">
        {/* SDK mounts Sami's avatar video here. It's only revealed once the
            call is live; until then the overlay covers it as a loader — the
            avatar photo (poster) when provided, otherwise the voice orb. */}
        <div ref={containerRef} className="sami-embed-mount" />
        {poster ? (
          // Hold the avatar photo until the video is genuinely painting frames,
          // then fade it out smoothly to reveal the video (covers the black gap).
          <div className={'sami-poster-overlay' + (videoLive ? ' is-hidden' : '')} aria-hidden>
            <img className="sami-poster-img" src={poster} alt="" />
            <div className="sami-poster-scrim" />
            {status !== 'error' && <div className="sami-poster-spinner" />}
            <div className="sami-poster-label">
              {status === 'error' ? 'Couldn’t connect' : 'Connecting…'}
            </div>
          </div>
        ) : (
          status !== 'live' && (
            <div className="sami-voice-overlay" aria-hidden>
              <div className="sami-voice-orb" />
              <div className="sami-voice-label">
                {status === 'error' ? 'Couldn’t connect' : bootstrapMsg}
              </div>
            </div>
          )
        )}
      </div>
      {error && <div className="sami-embed-error">{error}</div>}
      {!hideControls && (
        <div className="sami-embed-controls">
          <span className={`sami-status dot ${status === 'preparing' ? 'connecting' : status}`} />
          <span className="sami-status-label">
            {status === 'preparing' ? bootstrapMsg :
             status === 'connecting' ? 'Connecting…' :
             status === 'live' ? 'On a check-in call with Edo' :
             status === 'ended' ? 'Call ended' : 'Error'}
          </span>
          <div className="sami-embed-spacer" />
          <button className="icon-btn small" aria-label={muted ? 'Unmute' : 'Mute'} onClick={toggleMute}>
            {muted ? <MicOff size={14} /> : <Mic size={14} />}
          </button>
          <button className="icon-btn small danger" aria-label="End call" onClick={handleHangup}>
            <Phone size={14} style={{ transform: 'rotate(135deg)' }} />
          </button>
        </div>
      )}
    </div>
  );
}
