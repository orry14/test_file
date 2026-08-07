# Ropeteam — pending

Live and working: signup (open to any domain), org + roster, sign-in, web app
(app.ropeteam.ai), homepage (ropeteam.ai), API + Postgres (Railway), desktop app v1.1.0,
check-in avatar with tools calling back into api.ropeteam.ai, the Climb on web and desktop,
progress story on both.

Ordered roughly by what blocks whom.

## Product — decided, not built

- [ ] **A member report is looked up by an EXACT week bucket, so two managers
      see different answers for the same person.** `getReport` does
      `repo.getReport(memberId, resolvedFrom)` where `resolvedFrom` is the week
      start the VIEWER's machine computed. Measured on live data: reports are
      stored under five different buckets —

          2026-08-02T18:30Z  23   (IST Monday)
          2026-08-03T04:00Z   1   (a US machine)
          2026-07-27T00:00Z   1   (UTC)

      so an IST manager finds Varsha's report and a US manager, asking for
      `…T04:00Z`, misses and is told "No report for This Week yet". The token
      totals differ for the same reason (58.0M vs 51.0M) — different windows,
      not different data.

      **The symptom to recognise:** a report still blank after ~90 seconds for
      someone who clearly worked this week. Under 90s it is just being
      generated — the clients now retry with backoff and say so.

      **The fix already exists one layer over:** `listReportsForWindow` matches
      week reports by RANGE (±26h around the org bucket), pinned to
      `windowLabel === 'This Week'`, one report per member with the exact
      bucket preferred. That was written for the digest when Napster's org
      timezone was UTC while the team worked in IST. The single-member read
      never got it. Copy the same rule into `getReport` rather than inventing a
      second one, or the two will drift.


- [x] **Web theme toggle switches live.** `window.location.reload()` is gone, so
      filters, scroll, selection and open dialogs survive a flip and nothing
      re-fetches. One `cssVar` in `services/theme.ts` returns
      `var(--name, fallback)` — the browser resolves it at paint, so no
      component re-renders — and the 54 hex-alpha appends became
      `withAlpha(color, 0.35)`, which emits `color-mix` for a token and keeps
      the old `rgba()` for a literal hex. The 18 duplicated module-scope
      `getComputedStyle` helpers that froze every colour at import are deleted.
      Canvas is the one exception (chart.js cannot read `var()`):
      `ScoreSparkline` flattens through `resolveColor()` and depends on
      `useTheme()`, and `getChartTheme()` was already render-time.

- [ ] **Team-pooled baselines in the stored work report** (`day-spine.ts`). Both
      clients now draw their chart reference lines from the TEAM pool, but the
      stored report still computes its own from the member's own trailing 90
      days — so that one surface disagrees with every other. Not a one-liner:
      the report is generated on each member's own machine, which has no
      teammate data, so the baseline has to move server-side (or the report has
      to be handed a pooled baseline at save time). Accepted knowingly on
      2026-08-04; revisit when the report next gets worked on.

- [ ] **Per-org digital twin / avatar.** Admins and managers should create or assign the twin
      their org uses; Napster keeps the current companion, every other org shows whatever its
      admin set. Applies to BOTH the "Call twin" action and the round avatar bubble, so a
      member always sees their own org's avatar. Today `ROPETEAM_NAPSTER_COMPANION_ID` is a
      single global env var — this needs a per-org field on the org record plus per-org
      provisioning, and the twin-assignment UI gated to admins/managers.

- [ ] **Build screenshots: fix the copy, or build the upload.** Screenshots are captured only
      to the member's own Mac (`~/Library/Application Support/Ropeteam/screenshots/`, newest
      200, never uploaded — verified), but the Feed tells members "Build screenshots appear in
      your team's manager view", which the code does not do. Either correct the copy (one line
      in `ropeteam-app/app/src/components/Feed.jsx`, ~line 161 — the honest option, and
      consistent with "scaffolding, never surveillance") or actually build the upload path and
      a manager-side viewer. Decide before testers read that line and expect one or the other.

## Vendor — needs Edo / a commercial conversation

- [ ] **Napster concurrency cap.** 5 concurrent WebRTC sessions per organization is the
      platform limit, shared across every Ropeteam customer under one key, with no self-serve
      way to raise it. A daily standup clusters everyone into the same 30 minutes by design.
      Ask what tier or contract lifts it, and whether the 1-request-per-5-seconds connection
      rate limit rises with it.
- [ ] Delete/list endpoints for agents, knowledge bases and functions (needed for customer
      offboarding and GDPR deletion).
- [ ] Retention policy for sessions/transcripts on their side, and a delete-my-data path.
- [ ] SLA / status page — the check-in feature is a hard runtime dependency on them.
- [ ] Confirm the custom Azure OpenAI deployment path if Ropeteam wants to own its inference.

## Distribution

- [ ] **Notarize the desktop build.** Signing works (Developer ID: Touchcast LLC); notarization
      is skipped because the credentials aren't in the environment. Export `APPLE_ID`,
      `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` and re-run `npm run package` — steps in
      `ropeteam-app/app/DISTRIBUTION.md`. Until then testers need right-click → Open on first
      launch.
- [ ] Auto-updater + a download page (no publish feed configured yet).
- [ ] Electron 31 is ~18 months past EOL — upgrade before a public release.

## Ops switches (small, when you want them)

- [ ] **Resend webhook**: dashboard → webhook at `https://api.ropeteam.ai/api/webhooks/resend`
      (events: bounced, complained, suppressed) → put its `whsec_…` in `RESEND_WEBHOOK_SECRET`
      on Railway. The endpoint 404s until then; bounces are currently invisible.
- [ ] **DMARC**: move `p=none` → `p=quarantine` after ~Aug 18, once rua reports are clean.
- [ ] **Captcha**: set `TURNSTILE_SECRET_KEY` (Railway) + `VITE_TURNSTILE_SITE_KEY` (Vercel,
      needs a redeploy) now that signup is open to anyone. Wired both sides, off until set.
- [x] **Anthropic key** — no longer needed anywhere. Stories, session titles, narratives and
      live summaries all run on each member's own `claude` CLI (their subscription).
      `ROPETEAM_STORY_API_KEY` / `ROPETEAM_TITLING_API_KEY` stay unset; leave them that way.

## Engineering debt

- [x] **Desktop titling no longer touches Napster.** All 3 `napps-api.napster.ai` call sites in
      `electron/titler.cjs` now run through `electron/claude-cli.cjs` (shared with story-gen), so
      titles, narratives and live summaries need no key and no Napster proxy. One trade-off: the
      live status line arrives whole instead of streaming token-by-token.
- [ ] **Tool-webhook hardening.** `memberId` arrives in the model-supplied body; the server
      should validate it against a session minted at `createCallSession` rather than trusting
      it. Also: split `ROPETEAM_TOOL_KEY` from the KB HMAC key, `@SkipThrottle()` on the tool
      routes (the global IP limiter can 429 Napster), a real error envelope, and an audit log
      of every tool call.
- [ ] **Read model for tool calls.** `get_member_context` parses the whole ~400 KB snapshot to
      return ~3 KB; `save_checkin` traverses it three times to append ~200 bytes — inside a
      voice turn with a 10-second budget. Give check-ins their own doc type and split
      transcripts out of the snapshot.
- [ ] **KB migration.** Five new tools replace the three Napster-hosted markdown files, then
      delete `napster-kb-sync.service.ts` and strip the verbatim brief from
      `buildCheckinInstructions` — otherwise the same data still ships in the system prompt and
      the privacy win is only apparent.
- [ ] `AUTH_BOOTSTRAP_ADMIN_EMAILS` and the legacy global `User.role` are vestigial now that
      authorization reads the per-org membership. Remove once nothing references them.
- [ ] Two Napster env vars carry the same key (`ROPETEAM_NAPSTER_API_KEY`,
      `TWIN_PLATFORM_API_KEY`) — historically separate code paths; consolidate.
- [ ] Observability: no Sentry, no metrics, no structured JSON logs (35 `Logger` instances).
- [ ] Railway Postgres backups — the `documents` table is the entire product state.

## Realtime — where the polling line sits now

- [x] **Everything chat-shaped rides the socket** (shipped 2026-08-07): sidebar unread
      dots/previews patch in place from the message event, mark-read syncs across a member's
      clients over a per-user `read` event, the web bell gets pushed `notification` events.
      Per-user events are org-gated in the fan-out — one human's org-A events never reach
      their org-B session. The old polls remain only as 5-minute fallbacks plus a full
      re-sync on reconnect: REST is canonical, the stream accelerates.

Still polled, deliberately — do not "fix" these without reading why:

- **Team telemetry / snapshot views** (web org pages 30s, TeamAnalytics 60s, desktop Team
  tab 30s). The source data only arrives when desktops heartbeat (~45s) and batch-sync
  (~3min), so pushing cannot make these fresher — the poll cadence already matches the
  data's ceiling.
- **Desktop role/enrollment check** (60s, tiny signed request). Deliberate: a promotion or
  revocation lands without an app restart. Converting it buys almost nothing.
- **Local-only tickers** (usage reload, clocks, "updated Xs ago") — no network at all.
- **The desktop sync loop** (heartbeat 45s / batch 3min) — that's the app UPLOADING
  telemetry, inherently periodic, not display polling.

- [ ] **Twin page still tail-polls every 8s** — its messages don't go through the chat
      stream bus. The only remaining chatty poll; route twin replies through the bus with a
      per-user event (the org-gated plumbing now exists) if the Twin gets real use.

## Legal / brand

- [ ] Avantt fonts were deleted from the repos; confirm nothing else depends on that licence.
- [ ] DPA naming Napster as a sub-processor — conversation content and tool responses are
      processed on their infrastructure, and that must be disclosed to customers.
- [ ] Persona/likeness: "Edo" still appears in the macOS microphone permission string and a
      shipped photo. Decide what replaces it, or get a signed release.

## Work reports + team digest — what's next

- [x] **Manager score override** — click the impact dots on any item. Corrections win on
      read and persist per org.
- [x] **1:1 prep card** — on-demand, from their own words. Needs ROPETEAM_STORY_API_KEY.
- [x] **Unacknowledged wins** — complexity 4+ shipped work, dismissed once acknowledged.
- [x] **Systemic churn detector** — 3+ people churning on complexity-1/2 work.
- [x] **Model-fit** — flags premium spend concentrated on trivial work.
- [x] **One-pager export** — "Copy one-pager" on the team story; deterministic markdown.
- [x] **Quiet risk** — important in-progress work with no sessions for a week. Silent stalls
      never show up as blockers, which is exactly why they are the dangerous ones.

Also shipped unprompted, because a manager needs them:
- [x] **Week-over-week deltas** on every headline number — a bare count decides nothing.
- [x] **The all-clear** — an explicit "nothing needs you today". The most valuable thing a
      dashboard can tell a busy manager, and only worth anything if the detectors are trusted.
- [x] **Concentration risk** — expensive projects with a single contributor (a staffing call).

- [x] **Handled state** — a check on any insight clears it; wins record as acknowledged.
- [x] **Fragmentation mirror** — 3+ projects in a window, framed as an assignment problem.
- [x] **Ramp tracking** — members tracked under 28 days are read as a ramp, not a baseline.
- [x] **Coverage gap** — who is MISSING from the digest. A dashboard that looks complete and
      isn't quietly corrupts every other judgement on it.
- [x] **Repeat blockers** — the same blocker returning across windows is a process debt,
      distinct from one blocker ageing.
- [x] **Knowledge spread** — someone doing real work in an area new to them. A positive
      signal, deliberately: not every row should be a problem.

- [x] **Blocker clear-time trend** — median hours to clear, last 30 days vs the 30 before.
      Measured from the manager's own handled clicks; also lands in the one-pager.
- [x] **Scoping reference** — median cost of shipped work by complexity, deduplicated across
      overlapping windows so the same item is not counted three times.
- [x] **Glass surfaces** — `.glass` for content panels, `.glass-overlay` for modals, plus the
      ambient accent bloom the frosting works against. Matched from wope.com's actual computed
      values: content cards are FLAT glass; only floating panels get blur + a shadow in the
      page colour rather than black.
This round — all shipped:
- [x] **Team feed for managers** — every member's sessions and check-ins merged newest-first on
      the Overview, with blocker/win/work filters. Built from the snapshot already polled, so it
      adds no request.
- [x] **Web/app manager-view parity audited** — see the desktop section below for what it found.
- [x] **Glass on the desktop app** — same tokens and two-tier treatment as the web, plus the
      ambient orbs on `#root`. Solid `#13151F` fills that would have read as punched-out holes
      over frosted panels were swapped for the elevated tint.
- [x] **Digest email** — the one-pager as HTML, Monday 8am, to admins and team managers. Each
      recipient's copy is generated in THEIR scope, so the email cannot show more than the
      reader could already see. Off until `ROPETEAM_WEEKLY_DIGEST=true`.
- [x] **Clear-time and scoping render on the team story.**
- [x] **Device-signed reads for the report layer** — the audit's key finding: the desktop could
      WRITE reports/digests/prep but had no way to read them back, and insights are computed
      server-side at read time so it cannot derive them locally. Five new device routes
      (`report-cached`, `digest-cached`, `prep-cached`, `one-pager-cached`, `adjust-item-device`)
      unblock desktop parity.
- [x] **Report-generator health on the heartbeat** — a manager can see why a member's REPORT
      isn't appearing, not just their story.
- [x] **Electron upgraded 31 → 38** — 31.7.7's notarization was REVOKED by Apple, which is why
      macOS flagged `npm run dev` as malicious. The whole 31 line is dead; there is no patch.

Desktop manager parity — remaining, now unblocked:
- [ ] **Port the three cards to the desktop**: TeamStory (digest, insights, deltas, needs,
      spend-by-impact, projects, clear-time, scoping, copy one-pager), WorkReport (project-grouped
      items, rubric, receipts, impact override) and OneOnOne. API and transport are ready; this is
      renderer work in `src/App.jsx`.
- [ ] **`sync.cjs` read helpers + IPC** for the five new device routes (write halves already sit
      next to them).
- [ ] **Team feed on the desktop** — port `TeamFeed.tsx`; the desktop's Feed is per-member only.
- [ ] **MemberAnalyticsWindow has 6 of the web's ~14 panels** — close the gap, or decide
      deliberately which the desktop does not need.
      digest payload but nothing renders them yet.
- [ ] **Per-project owner view** — the digest sliced by project rather than by person, for
      leads who think in surfaces rather than headcount.
- [ ] **Deliberate NON-goals** — no wellbeing or burnout inference from activity, no
      after-hours or presence signals, no per-person aggregate score. These are recorded as
      out of scope on purpose, not as things nobody got to.
