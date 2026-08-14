import React, { useCallback, useEffect, useState } from 'react';

/**
 * "Connect Claude" — shown only when this machine cannot generate.
 *
 * Every summary, title and story runs through the member's OWN Claude Code, on
 * their own subscription. When that cannot authenticate the server generates
 * instead: nothing breaks, so nothing ever said anything. Measured on the live
 * fleet, 13 of 36 members had an enrolled, running app whose local generation
 * had never once worked — invisible to them and to us for as long as it had
 * been true.
 *
 * So this renders NOTHING while the machine is healthy, and the fix is one
 * click: the CLI prints a verification URL, main opens it, and the member
 * approves in a browser they are already signed into. No command to type, and
 * no email is pre-filled — a Claude account is often personal where the
 * Ropeteam address is work, and pre-filling would push them into the wrong one.
 */
export default function ClaudeConnect() {
  const [status, setStatus] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const check = useCallback((force = false) => {
    if (!window.tokenAPI?.claudeStatus) return;
    window.tokenAPI
      .claudeStatus({ force })
      .then((s) => setStatus(s || null))
      .catch(() => {});
  }, []);

  useEffect(() => {
    check();
    // Coming back from the browser is exactly when this changes.
    const onFocus = () => check(true);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [check]);

  useEffect(() => {
    if (!window.tokenAPI?.onClaudeStatus) return undefined;
    return window.tokenAPI.onClaudeStatus((s) => setStatus(s || null));
  }, []);

  const connect = useCallback(async () => {
    if (!window.tokenAPI?.claudeSignIn || busy) return;
    setBusy(true);
    try {
      await window.tokenAPI.claudeSignIn();
    } finally {
      setBusy(false);
      check(true);
    }
  }, [busy, check]);

  if (!status || status.ok) return null;

  // Out of subscription quota: signed in, nothing to connect — a sign-in
  // button would be a button that cannot work. Say why summaries paused.
  if (status.reason === 'limit') {
    return (
      <span
        className="tb-connect tb-connect-info"
        title={`Your Claude subscription hit its usage limit, so summaries and titles pause on this machine until it resets.${status.limitMessage ? ` Claude says: ${status.limitMessage}` : ''}`}
      >
        Claude limit reached
      </span>
    );
  }

  // A missing binary is a different problem with a different fix, and offering
  // "sign in" for it would be a button that cannot work.
  const missing = status.reason === 'no-claude-binary';
  if (missing) {
    return (
      <span
        className="tb-connect tb-connect-info"
        title="Claude Code isn't installed on this machine. Your work summaries run on your own machine, through your own Claude subscription — install Claude Code and they'll start generating here."
      >
        Claude Code not found
      </span>
    );
  }

  return (
    <button
      type="button"
      className="tb-connect"
      onClick={connect}
      disabled={busy}
      title="Your work summaries are being written on our servers because Claude Code isn't signed in here. Connect to run them on your own machine, on your own subscription."
    >
      {busy ? 'Connecting…' : 'Connect Claude'}
    </button>
  );
}
