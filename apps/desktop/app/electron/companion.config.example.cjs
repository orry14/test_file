'use strict';

// Shared companion config baked into the Ropeteam app, so team members don't
// each have to paste keys into Settings. Copy this file to
// `companion.config.cjs` and fill in the shared values. A user's OWN Settings
// entry still overrides anything set here (per-field).
//
// ⚠️  SECURITY
//   `companion.config.cjs` is bundled into the built app (electron/** ships in
//   the DMG) and is extractable by anyone who has the app. Only put keys you are
//   comfortable distributing to the whole team. It is gitignored so it never
//   lands in the repo — do NOT commit real secrets, especially to a public repo.
//
// Leave a field blank to fall back to the app default / the user's own Settings.

module.exports = {
  napster: {
    apiKey: '',        // shared Napster Companion API key (enables the check-in call for everyone)
    companionId: '',   // avatar / companion id (blank = built-in default)
    voiceId: '',       // voice id (blank = default)
  },
  titling: {
    apiKey: '',        // shared Anthropic key for Haiku session titling (optional)
  },
  sync: {
    environment: '',   // team default: local | development | stage | production (maps to the endpoint via store.cjs SYNC_ENVIRONMENTS)
    endpoint: '',      // custom override URL (e.g. a tunnel) — only used when no environment is set
    enabled: false,    // set true to turn on backend sync for everyone by default
    historyFrom: '',   // team-wide START date (e.g. '2026-07-01'): every member syncs all activity from this same day, so graphs begin together; unset = rolling last 7 days
  },
};
