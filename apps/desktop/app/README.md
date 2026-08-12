# Ropeteam — the Rope Team agent

A macOS menu-bar agent (Electron + React) that audits **Claude Code token consumption** on the machine it runs on — by model, session, and sub-task, priced at Anthropic's published rates — and lets the developer **check in** (what I'm doing / blockers / wins). It is the per-team-member client of the **Rope Team** system: telemetry + check-ins sync (opt-in, signed, summaries-only) to a cloud **Manager Agent** with a 1M-token context window that sees the whole team and helps coordinate and support it.

> Start with `docs/The-Rope-Team.pdf` for the full concept — the team survey, the rope-team framing, Goodhart's-law defenses, and the measurement architecture. `docs/SYNC-PROTOCOL.md` is the wire protocol.

---

## Quick start (developer)

```bash
npm install          # deps (Electron, React, Recharts, Vite, electron-builder)
npm run dev          # build renderer + launch the app
```

Requirements: macOS, Node 20+, and a machine that has run Claude Code (the app reads `~/.claude/projects/**/*.jsonl`). No API keys, no network — everything is local until sync is explicitly enabled.

> ⚠️ **Keep this project outside `~/Documents`, `~/Desktop`, and `~/Downloads`** (e.g. `~/Developer/token-traker`). macOS Privacy (TCC) protection blocks command-line tools — Claude Code, `vite`, `electron-builder` — from reading files in those folders after a restart, which silently breaks builds. See `DEPLOYMENT.md` §0.

Other commands:

```bash
npm start            # launch without rebuilding the renderer
npm run build        # vite build only (renderer → dist/)
npm run test:reader  # headless smoke test of the transcript parser
npm run package      # build the .app + .dmg into release/
```

New here? Open the app and click the **⌂ home icon** in the toolbar — the landing page explains the whole thing from inside the app. Full deployment details are in `DEPLOYMENT.md`.

---

## What the app does

| Surface | What you get |
|---|---|
| **Home** (⌂ icon) | An in-app landing page explaining what the tracker is, what each view does, the Rope Team concept, the trust rules, and how to get started. |
| **Menu bar** | Today's cost as the tray title; pulldown with today/week/month totals, quick actions, Start-at-Login toggle, Quit |
| **Activity side panel** | Always visible on the right: sessions + your check-ins + 30s delta "pulses" (+tokens/$/models/projects since last poll) in chat order, pinned to latest with a jump-down arrow. Chatbot-style composer at the bottom (*Doing / Blocker / Win / Note*, Enter to log), a circular 30s refresh ring (click = refresh now — one cycle updates dashboard, feed, panel, tray), and a rolling 1h/1d/7d token ticker. Token counts show their consumption duration ("2.1M over 3h"). Subagent/workflow sessions get readable names via Claude Haiku when an API key is set in Settings (batched, cached, ~fractions of a cent; graceful local fallback otherwise). |
| **Dashboard** | Cost/tokens by model and time window (today → all-time), charts, per-project tables, 30s auto-refresh |
| **Feed → Story view** | Usage clustered into sessions (with the names Claude Code shows in recents; agent/workflow runs folded into their parent). Click any session for a **narrative timeline**: an LLM-written overview, a **"Review notes"** block and per-step **code-review commentary** so a reviewer or the Manager Agent understands the work without the diff, a "where the tokens went" story, a spend sparkline, and every step grounded in the actual files touched and commands run. Needs an API key for the LLM layers; without one it shows the timeline + raw prompts. |
| **Settings** | Start at login, sync master switch (off by default), Manager Agent endpoint |

Closing the window hides to the tray — the agent keeps tracking. A LaunchAgent (`com.ropeteam.app`) can start it at login. A single-instance lock prevents double-launch.

---

## Architecture

```
electron/                 main process (all CommonJS)
├── main.cjs              window + tray + IPC + lifecycle (single-instance lock)
├── preload.cjs           contextBridge API (window.tokenAPI) — no node in renderer
├── dataReader.cjs        THE CORE: parses ~/.claude/projects/**/*.jsonl →
│                         flat usage records (dashboard) + clustered sessions (feed)
├── pricing.cjs           Anthropic published pricing + cache-write/read multipliers
├── store.cjs             settings.json + checkins.jsonl in userData
├── autostart.cjs         LaunchAgent install/remove (dev + packaged paths)
├── sync.cjs              Rope Team Protocol v1 client: Ed25519 keypair, signed
│                         envelopes, monotonic seq, audit log. INERT by default.
└── testReader.cjs        headless parser smoke test

src/                      renderer (React 18 + Recharts, built by Vite → dist/)
├── App.jsx               shell: main column (dashboard/feed/settings) + side panel
├── lib/aggregate.js      time-window filtering, bucketing, formatting
└── components/
    ├── SidePanel.jsx     always-on activity rail: sessions + check-ins timeline,
    │                     chat-style check-in composer with type selector
    ├── Feed.jsx          detailed feed: session cards + sub-task spend bars
    └── Settings.jsx      startup + sync settings

docs/
├── The-Rope-Team.pdf     the concept white paper (share this with the team)
├── rope-team-paper.html  its source (print via headless Chrome)
├── ROPE-TEAM.md          earlier markdown version (pre-Goodhart sections)
└── SYNC-PROTOCOL.md      Rope Team Sync Protocol v1 — implementation-ready

release/                  packaged output (.dmg) from `npm run package`
buildres/icon.icns        app icon
```

### Data-source contract (critical to understand before touching dataReader)

Claude Code appends one JSONL line per event to `~/.claude/projects/<encoded-project>/<sessionId>.jsonl`, live, as each assistant turn completes. The parser depends on these facts:

1. **Dedupe by `requestId`.** Claude Code re-writes usage entries (streaming/retries/compaction); raw data is ~2× inflated without dedupe. First occurrence wins.
2. **Exclude `model === "<synthetic>"`** — no real cost.
3. `message.usage` carries `input_tokens`, `output_tokens`, `cache_read_input_tokens`, and a `cache_creation.{ephemeral_5m,ephemeral_1h}_input_tokens` breakdown (fallback: `cache_creation_input_tokens` treated as 5m).
4. **Session title** = `type:"custom-title"` → `customTitle` (user-renamed), else `type:"ai-title"` → `aiTitle` (what Claude Code shows in recents).
5. **Human prompts vs. noise**: user-role entries include tool_results and injected content (skill bodies, `<system-reminder>`, `<command-name>`, task notifications). `isHumanPrompt()` filters these; each genuine prompt starts a new **sub-task**, and subsequent assistant usage is attributed to it.

Pricing (`pricing.cjs`): per-1M-token USD — Opus 4.x $5/$25, Sonnet $3/$15, Haiku $1/$5, Fable/Mythos $10/$50; cache writes ×1.25 (5m) / ×2 (1h) of input rate; cache reads ×0.1.

---

## Deployment

### A. Run from source (developers)

`npm install && npm run dev`. The tray appears in the menu bar; enable **Start at Login** from the tray or Settings.

### B. Distributable .dmg (end users)

```bash
npm run package        # → release/Ropeteam-1.0.0-arm64.dmg
```

The `.app` is inside the dmg (and under `release/mac-arm64/` after a build). **The build is unsigned/un-notarized** — recipients must right-click → Open the first time (Gatekeeper), or you must add Developer ID signing + notarization to the `build.mac` config before wide distribution.

### C. Team rollout (the Rope Team)

1. Ship the dmg to each member; the app runs local-only by default.
2. Stand up the sync server per `docs/SYNC-PROTOCOL.md` (§9 has the server checklist: `/enroll`, `/sync`, `/keys/rotate`, `/admin/revoke`, `/digest/me`).
3. Issue one-time enrollment tokens out of band; members enable sync in Settings.
4. Wire nightly Tier-2 digests into the Manager Agent (1M context; ~500 tokens/member/day).

---

## Code review guide

Review in this order — it follows the data:

1. **`electron/dataReader.cjs`** — everything depends on it. Check: dedupe correctness, injection-marker list (`INJECTION_MARKERS`) against your own transcripts, sub-task attribution logic (`startSubtask`), the meaningful-subtask threshold (≥2% of session cost / top 3 / cap 12).
2. **`electron/pricing.cjs`** — rates against Anthropic's current pricing page; regex model matching order (fable|mythos before opus matters not, but Unknown fallback returns $0 — silent undercount for unrecognized models; consider logging).
3. **`electron/sync.cjs`** — the security-sensitive file. Verify: nothing transmits unless `settings.sync.enabled && endpoint && enrolled`; summary builders carry no raw prompt text (conversation turns go only through the transcript pipeline, redacted, and only when the org enables it); canonical-JSON stability; write-ahead seq (fsync before send); audit log append-only.
4. **`electron/main.cjs`** — IPC surface (5 handlers), single-instance lock, tray rebuild cadence, hide-on-close behavior.
5. **`src/`** — presentational; `aggregate.js` window math (weeks start Monday, local time) is the only logic worth scrutiny.

### Known gaps / TODOs (honest list)

- **Private key storage**: currently a `0600` PEM in userData (`sync.cjs` TODO) — protocol spec requires macOS Keychain; move via `security add-generic-password` or Electron `safeStorage` before real rollout.
- **No server exists yet** — `sync.cjs` is a verified client stub (signing round-trip tested); the cloud Manager Agent is unbuilt. Protocol §9 is the checklist.
- **Enrollment UI** — Settings collects endpoint/name, but the one-time-token enrollment flow has no UI yet.
- **Per-session private toggle & redaction editor** — specified in the protocol (§5), not yet in the Feed UI.
- **Unsigned build** — add Developer ID + notarization for distribution beyond the team.
- **Parser performance** — full re-read every 30s (~40 files, <100ms today); switch to mtime-based incremental parsing or `fs.watch` if transcript volume grows 10×.
- **Windows/Linux** — macOS-only assumptions in tray title, LaunchAgent, and paths.

### Picking this up with Claude Code

This repo was built entirely with Claude Code. Useful entry points for your own session: run `npm run test:reader` first to confirm the parser works against *your* `~/.claude` data; read `docs/SYNC-PROTOCOL.md` before touching `sync.cjs`; the memory files this project accumulated live in the original author's `~/.claude` and are summarized in the Data-source contract above, so nothing is lost.

---

## Trust rules (product constraints — do not "optimize" these away)

Secrets never leave the machine — redacted at source before any turn syncs. Conversations sync only where the org enables it and are stored encrypted; private sessions never sync, and pre-consent history is never uploaded. Sync is opt-in, off by default. No leaderboards. Token counts never appear as scores or in performance reviews. Wellness signals (future) compute locally and surface to the individual only. Every payload that leaves is signed, receipted, and locally audited. See the white paper's §05–§08 for why these are load-bearing.
