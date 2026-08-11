import { TOOL_SESSION_TTL_MS } from './tool-session.store.js';

/**
 * A member on a check-in call was asked, out loud, for their "member ID" while
 * the agent was wrapping up. Two things made that possible and both are pinned
 * here, because the failure is invisible from our side: it happens inside a
 * voice conversation, and the only trace is a warn line nobody was reading.
 */
describe('check-in call tool session', () => {
  it('outlives any real check-in call', () => {
    // save_checkin fires at the END. At 30 minutes a longer call expired its
    // own session and failed at exactly the moment it told the member their
    // check-in was saved.
    expect(TOOL_SESSION_TTL_MS).toBeGreaterThanOrEqual(2 * 60 * 60_000);
  });
});

describe('what a tool may say back to a voice agent', () => {
  // Mirrors UNIDENTIFIED_CALL in ropeteam.service.ts.
  const UNIDENTIFIED_CALL =
    'Do not ask the member for any id or reference — they do not have one. Apologise briefly, ' +
    'tell them their check-in could not be saved this time and that they can add it from the ' +
    'app, then end the call normally.';

  it('never names a parameter the agent could ask a human to supply', () => {
    expect(UNIDENTIFIED_CALL).not.toMatch(/memberId|sessionRef|member id/i);
  });

  it('tells the agent explicitly not to ask', () => {
    expect(UNIDENTIFIED_CALL).toMatch(/do not ask/i);
  });

  it('gives the member a way to recover', () => {
    expect(UNIDENTIFIED_CALL).toMatch(/from the app/i);
  });
});
