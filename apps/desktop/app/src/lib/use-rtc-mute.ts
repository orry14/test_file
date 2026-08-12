// Reliable WebRTC microphone mute, regardless of how the underlying SDK
// acquires its audio. Ported from the avatar vendor's reference client.
//
// @touchcastllc/napster-companion-api has no public mute API on the instance,
// and setting track.enabled=false on our own getUserMedia stream doesn't help
// (the SDK requests its own stream). The only reliable mute is to disable /
// detach the audio track on the RTCPeerConnection senders that actually
// transmit over the wire. We monkey-patch getUserMedia and the
// RTCPeerConnection constructor to capture both layers, and restore both on
// unmount.

import { useEffect, useRef, useCallback } from 'react';

export function useRtcMute(active: boolean) {
  const audioStreamsRef = useRef<MediaStream[]>([]);
  const peerConnectionsRef = useRef<RTCPeerConnection[]>([]);
  const mutedRef = useRef(false);
  // Tracks pulled off senders while muted, so we can restore them on unmute.
  const detachedTracksRef = useRef(new Map<RTCRtpSender, MediaStreamTrack>());

  useEffect(() => {
    if (!active) return;

    audioStreamsRef.current = [];
    peerConnectionsRef.current = [];

    // ── Patch MediaDevices.prototype.getUserMedia ──────────────────────────
    const protoMD = MediaDevices.prototype;
    const origProtoGUM = protoMD.getUserMedia;
    protoMD.getUserMedia = async function patchedGUM(constraints) {
      const stream = await origProtoGUM.call(this, constraints);
      try {
        if (constraints && constraints.audio && stream.getAudioTracks().length > 0) {
          audioStreamsRef.current.push(stream);
          if (mutedRef.current) {
            stream.getAudioTracks().forEach((t) => { t.enabled = false; });
          }
        }
      } catch { /* never break getUserMedia */ }
      return stream;
    };

    // ── Patch the RTCPeerConnection constructor ───────────────────────────
    const OrigRTCPC = window.RTCPeerConnection;
    const PatchedRTCPC: any = function (...args: any[]) {
      const pc = new OrigRTCPC(...(args as [RTCConfiguration?]));
      peerConnectionsRef.current.push(pc);
      return pc;
    };
    PatchedRTCPC.prototype = OrigRTCPC.prototype;
    PatchedRTCPC.generateCertificate = OrigRTCPC.generateCertificate;
    window.RTCPeerConnection = PatchedRTCPC;

    return () => {
      protoMD.getUserMedia = origProtoGUM;
      window.RTCPeerConnection = OrigRTCPC;
      audioStreamsRef.current = [];
      peerConnectionsRef.current = [];
    };
  }, [active]);

  const setMuted = useCallback((muted: boolean) => {
    mutedRef.current = muted;

    // Layer 1: disable audio tracks on captured streams.
    for (const stream of audioStreamsRef.current) {
      stream.getAudioTracks().forEach((t) => { t.enabled = !muted; });
    }

    // Layer 2: on every captured peer connection's audio sender, REMOVE the
    // track while muted (replaceTrack(null)) — not just disable it. A disabled
    // track still transmits silence, which the server's transcription can
    // hallucinate words from. Sending no track means nothing to transcribe.
    // The pulled track is saved and restored on unmute.
    for (const pc of peerConnectionsRef.current) {
      try {
        for (const sender of pc.getSenders()) {
          if (muted) {
            const t = sender.track;
            if (t && t.kind === 'audio') {
              detachedTracksRef.current.set(sender, t);
              t.enabled = false;
              try { void sender.replaceTrack(null); } catch { /* ignore */ }
            }
          } else {
            const saved = detachedTracksRef.current.get(sender);
            if (saved) {
              saved.enabled = true;
              try { void sender.replaceTrack(saved); } catch { /* ignore */ }
              detachedTracksRef.current.delete(sender);
            } else if (sender.track && sender.track.kind === 'audio') {
              sender.track.enabled = true;
            }
          }
        }
      } catch { /* PC may be closed; ignore */ }
    }
  }, []);

  // Hard severance on hang-up: actually stop the SDK's captured mic tracks and
  // close its peer connections so the agent stops receiving audio even if
  // instance.destroy() leaves them open.
  const teardown = useCallback(() => {
    for (const stream of audioStreamsRef.current) {
      try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    }
    for (const pc of peerConnectionsRef.current) {
      try { pc.getSenders().forEach((s) => { try { s.track && s.track.stop(); } catch { /* ignore */ } }); } catch { /* ignore */ }
      try { pc.close(); } catch { /* ignore */ }
    }
    audioStreamsRef.current = [];
    peerConnectionsRef.current = [];
    detachedTracksRef.current.clear();
  }, []);

  return { setMuted, teardown };
}
