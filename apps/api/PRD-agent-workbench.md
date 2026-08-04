# PRD — Workbench: run agentic coding from inside Ropeteam

Status: proposal, nothing built. Research verified 2026-08-04 against the live
grok-build repo and the three Ropeteam repos. Companion doc:
`PRD-buzz-messaging.md`.

## The ask

Make the desktop app usable *as* a coding agent — "use the app like Claude Code
itself" — and evaluate reusing xAI's newly open-sourced grok-build
(github.com/xai-org/grok-build) to get there.

## Recommendation, up front

Build the Workbench on **the member's own `claude` CLI in headless streaming
mode**, extending `electron/claude-cli.cjs`. Use grok-build for what it is
actually good for in our world:

1. **Phase 2 — observe it.** Teach `dataReader.cjs` to read `~/.grok/sessions`
   the way it reads `~/.claude/projects`, so members who use grok-build show up
   in reports at all. This widens the product's core promise (one live picture
   of the team's agent work) to a second tool.
2. **Phase 3 — optional second engine.** grok-build's headless output
   deliberately speaks Claude Code's `stream-json` wire format, so once the
   Workbench renders a Claude stream, offering grok as an engine choice is
   mostly a spawn variant — for members who hold SuperGrok subscriptions.
3. **Never — fork or embed its code.** The UI is a Rust terminal app with no
   embeddable layer, and the repo accepts no external PRs, so a fork is
   permanently downstream of a daily-synced 1.5M-line monorepo mirror.

The decisive argument for Claude-as-engine is not loyalty, it is plumbing:
**work done through an embedded `claude` session lands in `~/.claude/projects`
and flows into the member's metrics, report and story with zero new ingest.**
The entire observation pipeline — incremental scan, dedup, project resolution,
history floor, report generation — already exists and is engine-blind at the
prompt layer. A grok-powered workbench would produce sessions our reader cannot
see until we build a second reader, and would require every member to hold a
second paid subscription, against the load-bearing rule that model calls run on
the machine of whoever benefits, on their own subscription, with no shared key.

## What grok-build actually is (verified 2026-08-04)

A terminal coding agent directly comparable to Claude Code: full-screen TUI,
file edit / shell / web tools, MCP client, skills (`SKILL.md`, same shape as
ours), subagents, plan mode, session forking into git worktrees. Shipped as
`grok`, built from a ~65-crate Rust workspace.

| Fact | Detail |
|---|---|
| License | Apache-2.0 (clean), with in-tree ports of openai/codex and sst/opencode tool code, disclosed |
| Health | 24.1k stars, created 2026-07-14, public for ~3 weeks; near-daily bot-synced commits from an internal monorepo |
| Governance | **Issues, PRs, discussions disabled.** "Published for source transparency and local builds" — no upstream path for patches |
| Releases | No GitHub releases; binaries only via `x.ai/cli` installer + auto-updater |
| Auth | Browser OAuth against a **consumer SuperGrok subscription** (their analog of our claude-subscription model), tokens in `~/.grok/auth.json`; `XAI_API_KEY` fallback; enterprise OIDC; pluggable auth binary |
| Provider-agnostic | Yes — per-model `base_url` + backend (`chat_completions`, `responses`, or Anthropic `messages`); docs include a worked Claude config |
| Claude compat | Deep and explicit: reads `.claude/settings.json`, `~/.claude/skills`, `CLAUDE.md`; imports Claude transcripts; headless `streaming-messages-json` output is documented as matching Claude Code's stream-json framing so existing consumers "work without changes" |
| Sessions on disk | `~/.grok/sessions/<url-encoded-cwd>/<uuid>/` — `summary.json` index, `updates.jsonl` + `chat_history.jsonl` (append-only), `signals.json` with pre-aggregated counters |
| Embeddable UI | **No.** Ratatui TUI only. Sanctioned programmatic surfaces are ACP JSON-RPC (`grok agent stdio`, TS SDK available) and headless stream-json |
| Telemetry | `signals.json` fields are documented as "periodically synced to the backend" — xAI's, under their settings, not ours |

Two facts worth keeping even if we build nothing: their session layout fixes
Claude Code's lossy cwd encoding (URL-encoded, reversible — the exact bug our
`projectNameFromContent` works around), and their `foreign_sessions/claude.rs`
is a worked example of parsing *our* transcript format with bounded reads
(64KB chunks, 4MB head cap) — independent validation of the `forEachLine`
approach we landed after the 652MB-transcript incident.

## Why claude-as-engine, spelled out

| Dimension | `claude` CLI engine | grok-build engine |
|---|---|---|
| Member credential | Already have it — every member's subscription is the product's foundation | New vendor, new per-member subscription; or an Anthropic API key via grok's provider config, which violates no-shared-key and the About-page promise |
| Work shows up in reports | Automatically — transcripts land where `dataReader` already scans | Invisible until a second reader exists |
| Wire format for our UI | `claude -p --output-format stream-json` | Same format (deliberately) — tie |
| Embeddable UI | None (Agent SDK is a library, not UI) | None — tie |
| Codebase leverage | `claude-cli.cjs` already locates the binary, strips API keys, spawns and parses | Nothing exists |
| Third-party telemetry | None beyond Anthropic's own product telemetry | `signals.json` syncs to xAI under their switches — a fact our privacy copy would have to carry |

The tie rows matter: because neither ships an embeddable UI and both emit the
same stream format, the Workbench UI we build is engine-agnostic by
construction. We are not choosing against grok forever; we are choosing what
v1 must run on.

## Product spec — Workbench v1

### What it is

A new desktop rail destination, **Workbench**, where a member picks a project,
types a prompt, and watches a real agent session run — streamed assistant text,
tool-call cards, file diffs, permission prompts, a stop button, and resume.
It is the member's own Claude Code, wearing Ropeteam's UI.

### Who it is for

Members only. It is a *doing* surface, not a viewing surface. Managers get
nothing new: a workbench session syncs exactly like any other session — title,
AI summary, totals — never the prompt, never the transcript. No new
visibility, so no new copy obligations on the Trust page.

### Core flows

1. **Pick a project.** The picker lists repos the scanner already knows from
   the member's transcript history (`dataReader`'s project identities — repo
   root walk-up, same rules), plus a browse button. No free-text paths.
2. **Run.** Main process spawns `claude -p --output-format stream-json
   --verbose` with the prompt on stdin and **cwd = the real project
   directory**. Events stream to the renderer over new `workbench:*` IPC
   channels (precedent: `live:delta` / `live:done`).
3. **Approve.** Permission requests render as cards (edit file X, run command
   Y) with allow / deny. See the permission section — this is the one genuine
   technical spike.
4. **Continue.** Follow-up prompts resume the same session (`--resume
   <sessionId>`; the id arrives in the stream's init event). Session list =
   the member's own local transcripts, which "My feed" already renders — a
   workbench session appears there automatically, because it is just a
   session.

### The cwd decision — the load-bearing one

`claude-cli.cjs` today runs every call in a scratch cwd that `dataReader`
excludes, so summarising work never inflates the member's metrics. The
Workbench **inverts this on purpose**: it runs in the real project directory,
so its transcripts are indistinguishable from terminal Claude Code sessions —
counted, reported, storied. That is correct: workbench work is real work.

The invariant to hold, pinned by a test: **generation calls (story, report,
titles, narration) keep the scratch cwd; only member-initiated workbench
sessions get a real cwd.** The failure mode if this drifts is the original bug
in reverse — the app's own summarisation inflating member metrics.

### Engine plumbing

- Extend `claude-cli.cjs` (or a sibling `workbench-runner.cjs` sharing
  `locateBinary`/`childEnv`) with a streaming spawn: long-lived child per
  session, line-delimited JSON parsed in main, forwarded to the renderer.
- Env stripping stays exactly as is — `ANTHROPIC_API_KEY` and friends deleted,
  forcing the subscription. The Workbench must never become a route to a key.
- Timeouts: no fixed kill timer on an interactive session (the 90s default
  is for one-shot calls). Instead: stop button → SIGINT, escalate to SIGKILL;
  kill orphans on app quit.
- `--model` passthrough from a small model selector (default: whatever the
  member's CLI defaults to — do not impose).

### Permissions — the honest hard part

Headless `-p` mode does not prompt; it denies non-allowlisted tools. Options,
in order of preference, to be settled by a spike before committing the UI:

1. **v1 ships conservative and simple:** `--permission-mode acceptEdits` +
   explicit per-project consent ("Claude may edit files in this project"),
   with Bash gated by an allowlist the member edits in Settings
   (`--allowedTools` / `--disallowedTools`). No mid-run prompts; a denied tool
   surfaces in the stream as a visible "blocked — allow in settings?" card.
2. **v1.1 adds real mid-run approval** via the sanctioned mechanism for
   exactly this: `--permission-prompt-tool` pointing at a local MCP tool the
   main process hosts, or the Claude Agent SDK's `canUseTool` callback if we
   adopt the SDK. Spike decides which; the SDK buys hooks and session
   management but adds a dependency where a bare spawn matches the codebase's
   existing pattern.
3. `--dangerously-skip-permissions` is never shipped, not even behind a flag.

### Safety posture

The Workbench moves Ropeteam from observer to actor — an agent editing files
and running commands on the member's machine, on our UI's authority.

- Everything is local. No server round-trip, no new device-signed routes, no
  new powers for the device key (which is a 0600 file, not Keychain — do not
  widen what a stolen key can do).
- Actions are attributable: keep a local `workbench-audit.jsonl` next to the
  existing sync `audit.jsonl` — session id, cwd, tools approved, commands run.
  Local only, never synced.
- Prompt injection through repo content is real; the mitigation is the
  permission gate plus the env stripping that already ensures no vendor
  credentials exist in the child env to exfiltrate.
- Screenshots: workbench sessions get build-screenshot capture like any other
  session, same `projectAliases` gate, nothing new.

### Where it appears

Follows the established pattern exactly (`App.jsx`): one `NAV_ITEMS` entry,
added to both `MEMBER_NAV` and `MANAGER_NAV` (it is personal, not gated), one
`nav.mode === 'workbench'` render line. Run `check:hooks` and `check:undef`
before packaging, as always — this is a big new JSX surface in a repo with no
typechecking.

## Phase 2 — read grok-build sessions (the actually-valuable grok integration)

The product's thesis is one live picture of the team's agent work. Today that
means Claude Code (and Cowork). grok-build is three weeks old with 24k stars;
some teams will run both. A member's grok work being invisible is the same
class of hole as the 652MB-transcript incident — silent undercount.

- New source in `dataReader.cjs`: scan `~/.grok/sessions/<enc-cwd>/<uuid>/`.
  `summary.json` gives id, cwd, timestamps, title; `chat_history.jsonl` /
  `updates.jsonl` give messages and tool calls; usage events carry tokens.
  Decode the cwd (URL-decoding — reversible, unlike Claude's), then the same
  `repoRootOf` walk-up for project identity.
- Tag `source: 'grok'` (the `cowork`/`code` tagging already exists at
  `dataReader.cjs:883`). Same incremental `(mtimeMs, size)` cache, same
  `forEachLine` bounded reads, same dedup discipline, same history floor.
- Everything downstream is already engine-blind: sessions are normalized
  before reports, stories, insights and the digest ever see them.
- Privacy copy addendum, required before shipping: Ropeteam reads grok files
  locally, exactly as it reads Claude's — but grok-build itself syncs
  `signals.json` analytics to xAI under *its* settings. We must not imply our
  local-first promise governs a third-party binary.
- **Gate on demand, not enthusiasm.** Same lesson as the git-remote decision:
  instrument first (a cheap existence check for `~/.grok/sessions` on the
  heartbeat), build the parser when the count is nonzero. The format is three
  weeks old and moves daily; parsing it before anyone uses it buys maintenance
  of a moving target for zero users.

## Phase 3 — grok as a second Workbench engine (optional, cheap, later)

For members who hold SuperGrok subscriptions: an engine dropdown. Because
`grok -p --output-format streaming-messages-json` intentionally emits Claude
Code's wire format, the renderer, permission cards and session plumbing are
already built; the work is a spawn variant (binary discovery, auth presence
check via `~/.grok/auth.json`, their flag names for allow/deny). Their ACP
mode is the richer integration surface but a second protocol for the same
outcome — not worth it until stream-json proves insufficient.

Their per-model provider config could technically point grok at Anthropic's
API — we will not surface that: it requires an API key, and no-key-anywhere is
the architecture.

## Non-goals

- No server-side execution of anything. The server never runs an agent, never
  holds a key, never sees a prompt.
- No manager-facing workbench surface, no "watch a member's session live" —
  that is the surveillance shape the product exists to refuse.
- No fork of grok-build, no vendored Rust, no embedding of its TUI.
- No auto-updating or bundling of either CLI — members install and
  authenticate their own tools; we locate binaries, we do not distribute them.

## Open questions

1. Raw CLI spawn vs Claude Agent SDK for the runner — decided by the
   permission spike (SDK's `canUseTool` vs `--permission-prompt-tool` MCP).
   Default: raw spawn, consistent with `claude-cli.cjs`.
2. Windows/Linux: current desktop is macOS-first (`.dmg`); Workbench inherits
   that, no new platform work.
3. Does anyone on the team use grok-build today? Decides Phase 2 timing.
4. Concurrent sessions per member in v1 (proposal: one; the dashboard-style
   multi-session view grok ships is explicitly out of scope).

## Phasing and rough effort

| Phase | Scope | Estimate |
|---|---|---|
| 0 | Spike: stream-json render loop, resume, permission mechanics, kill/cleanup | 3–5 days |
| 1 | Workbench v1: rail page, project picker, run/approve/continue, audit log, tests (`check:hooks`, `check:undef`, cwd-invariant spec) | 2–3 weeks |
| 2 | grok session reader behind the demand gate + privacy copy | ~1 week when triggered |
| 3 | grok engine option | ~1 week |

Facts that move daily (grok version was 0.2.119 at research time, repo is a
mirror): re-verify the session layout and flag names at Phase 2/3 build time,
not from this doc.
