# Deployment Guide — Ropeteam

How to run, package, distribute, and pick this project up with Claude Code. For what the app *is*, read `README.md`; for the concept, `docs/The-Rope-Team.pdf`; for the sync wire protocol, `docs/SYNC-PROTOCOL.md`.

---

## 0. Prerequisites

- **macOS** (Apple Silicon or Intel). The tray, LaunchAgent, and paths are macOS-specific.
- **Node 20+** and npm.
- A machine that has run **Claude Code** (the app reads `~/.claude/projects/**/*.jsonl`).
- Optional: an **Anthropic API key** — unlocks Haiku-generated session names, narrative storytelling, and code-review commentary. Everything else works without it.

> ⚠️ **Do not keep the project inside `~/Documents`, `~/Desktop`, or `~/Downloads`.** macOS TCC (Privacy) protection blocks command-line tools — including Claude Code and `vite`/`electron-builder` — from reading files in those folders after a restart, which silently breaks the build. Keep it somewhere like `~/Developer/token-traker`. (This project was moved there for exactly that reason.)

---

## 1. Run from source

```bash
cd ~/Developer/token-traker
npm install          # first time only
npm run dev          # build renderer + launch the app
```

The app appears in the **menu bar** (today's spend is the tray title) and opens its window. Closing the window hides to the tray; the agent keeps tracking. Quit from the tray menu.

| Command | Does |
|---|---|
| `npm run dev` | `vite build` + launch |
| `npm start` | launch without rebuilding the renderer |
| `npm run build` | build renderer only → `dist/` |
| `npm run package` | build renderer + produce the `.app` and `.dmg` in `release/` |
| `npm run test:reader` | headless smoke test of the transcript parser |

---

## 2. Start at login

Toggle **Start at Login** in the tray menu or Settings. It installs a LaunchAgent at `~/Library/LaunchAgents/com.ropeteam.app.plist` whose `ProgramArguments` are derived from the app's own location (`electron/autostart.cjs`), so it works in both dev and packaged modes. If you move the project, re-toggle it to rewrite the path.

Manual control:
```bash
launchctl unload ~/Library/LaunchAgents/com.ropeteam.app.plist   # disable
launchctl load  ~/Library/LaunchAgents/com.ropeteam.app.plist    # enable
```

---

## 3. Package a distributable

```bash
npm run package
```

Produces, under `release/`:
- `Ropeteam-1.0.0-arm64.dmg` — the installer to hand to end users.
- `mac-arm64/Ropeteam.app` — the raw app bundle (also inside the dmg).

Config lives in `package.json` under `"build"` (electron-builder). The icon is `buildres/icon.icns`.

> **The build is unsigned / un-notarized** (`"identity": null`). First launch on another Mac requires **right-click → Open** to get past Gatekeeper. For wide distribution, add an Apple Developer ID and notarization to `build.mac` before shipping.

### End-user install
1. Open the `.dmg`, drag **Ropeteam** to Applications.
2. First run: **right-click the app → Open → Open** (one-time Gatekeeper bypass).
3. It lands in the menu bar. Optionally enable Start at Login and add an API key in Settings.

---

## 4. Team rollout (the Rope Team)

The app is single-user and local-first by default. To make a fleet of them feed a central Manager Agent:

1. **Distribute the `.dmg`** to each developer. Each runs local-only until they opt in.
2. **Stand up the sync server** per `docs/SYNC-PROTOCOL.md` §9 (server checklist): `POST /enroll`, `POST /sync`, `POST /keys/rotate`, `POST /admin/revoke`, `GET /digest/me`. TLS 1.3, Ed25519 signature verification, anti-replay, append-only event store.
3. **Issue one-time enrollment tokens** out of band (e.g. Slack DM). Each developer enables sync in Settings and enrolls.
4. **Wire the nightly Tier-2 digests** into the Manager Agent's 1M context (~500 tokens/member/day; ~36 people ≈ 18K tokens).

Tier-1 summaries (titles, descriptions, sub-task summaries, spend, check-ins, and the LLM narratives/review commentary) always lead; where an org enables transcript sync, the conversation follows — code included, secrets redacted at source, stored encrypted. Sessions marked private sync as an aggregate count + cost only.

---

## 5. Picking this up with Claude Code (for the next developer)

This repo was built end-to-end with Claude Code. To continue it in your own session:

1. **Clone/unzip somewhere outside `~/Documents`** (see the TCC warning above).
2. `npm install`, then `npm run test:reader` — confirms the parser works against *your* `~/.claude` data before you touch anything.
3. **Read before editing:**
   - `README.md` → *Data-source contract* — the non-obvious rules the parser depends on (dedupe by `requestId`, exclude `<synthetic>`, `ai-title`/`custom-title`, human-prompt filtering, agent-run folding).
   - `docs/SYNC-PROTOCOL.md` — required before touching `electron/sync.cjs`.
4. **Review order** (follows the data): `electron/dataReader.cjs` → `pricing.cjs` → `titler.cjs` → `sync.cjs` → `main.cjs` → `src/`.
5. **Ask Claude Code** to run `npm run dev` and open a session in the Feed to see the narrative timeline; iterate from there.

### Architecture at a glance
```
electron/
  main.cjs         window + tray + IPC + lifecycle (single-instance lock)
  preload.cjs      contextBridge API (window.tokenAPI) — no node in renderer
  dataReader.cjs   parses ~/.claude/projects/**/*.jsonl → records + folded sessions + per-step actions
  pricing.cjs      Anthropic pricing + cache multipliers
  titler.cjs       Haiku titling + narrative/review-commentary; overhead ledger (excluded from totals)
  store.cjs        settings.json + checkins.jsonl in userData
  autostart.cjs    LaunchAgent install/remove (dev + packaged paths)
  sync.cjs         Rope Team Protocol v1 client (Ed25519, signed, opt-in, inert by default)
src/
  App.jsx          shell: Home / Dashboard / Feed / Settings + always-on side panel
  lib/aggregate.js window math + formatting (fmtUSD, fmtTokens, fmtDuration)
  components/       Home · Feed (story timeline + review commentary) · SidePanel · Settings
docs/               The-Rope-Team.pdf · SYNC-PROTOCOL.md · ROPE-TEAM.md
release/            packaged .app + .dmg (from npm run package)
```

### Known gaps / TODO
- **Private key storage**: `sync.cjs` currently keeps the Ed25519 key as a `0600` PEM in userData; the protocol requires macOS Keychain (`security` CLI or `safeStorage`) before real rollout.
- **No server exists yet** — `sync.cjs` is a verified client stub (signing round-trip tested); the cloud Manager Agent is unbuilt. Protocol §9 is the checklist.
- **Enrollment UI** — Settings collects endpoint/name but the one-time-token flow has no UI.
- **Per-session private toggle & redaction editor** — specified (protocol §5), not yet in the Feed UI.
- **Unsigned build** — add Developer ID + notarization for distribution beyond your team.
- **macOS-only** — tray title, LaunchAgent, and paths assume macOS.

---

## 6. Trust rules (do not "optimize" away)

Secrets never leave the machine — redacted at source before any turn syncs. Conversations sync only where the org enables it and are stored encrypted; private sessions never sync. Sync is opt-in, off by default. No leaderboards. Token counts never appear as scores or in performance reviews. The app's own AI calls (titling, narration, review commentary) are metered in a separate overhead ledger and **excluded from all usage totals**. Every payload that leaves is Ed25519-signed, receipted, and locally audited.
