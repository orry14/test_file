/**
 * A short two-note chime, synthesised rather than shipped as an asset — there
 * is no file to bundle, miss, or fail to decode.
 *
 * Lives here rather than in the Chat screen because a notification that only
 * fires while you are looking at Chat is not a notification. The app shell
 * owns it now, same as the socket.
 */
let ctx: AudioContext | null = null;

export function chime() {
  try {
    const Ctor = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctor) return;
    ctx = ctx || new Ctor();
    // Chromium suspends the context until a gesture; resuming is a no-op once
    // the member has clicked anything at all, which by this point they have.
    if (ctx.state === 'suspended') void ctx.resume();
    const now = ctx.currentTime;
    [880, 1174.7].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const at = now + i * 0.09;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.055, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 0.18);
    });
  } catch {
    /* no audio device — a missing sound must never break the app */
  }
}
