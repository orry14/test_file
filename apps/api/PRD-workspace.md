# PRD — Workspace: agent sessions, chat, and agents in one surface

Status: approved direction, implementation starts on `feature/workspace`.
This replaces the two earlier split PRDs (buzz-messaging, agent-workbench);
their vendor research survives as appendices A and B. Spike results in
appendix C were measured on this machine on 2026-08-04. This revision
incorporates a three-reviewer verification pass (codebase claims, decision
consistency, adversarial) run the same day.

## The product in one paragraph

A member starts a coding task inside Ropeteam. That creates a **session** —
one object with two faces: an agent run (Claude, on the member's machine, in
the real project directory) and a **thread**. The agent posts its progress
into the thread as it works. The session is private by default; sharing it is
an explicit act, and a shared session's thread appears in team chat where
teammates can read along and post into it. Around that live channels, DMs,
mentions, reactions and files — one message model, one visibility door, one
transport. Agents are participants, not features: the coding agent posts into
its own session, and later the digest posts itself into a managers channel.

This is Buzz's insight (agents belong in the conversation) built
session-first instead of channel-first, because Ropeteam's data model is
work-first — sessions, projects, reports — and the session gives the thread a
natural boundary and lifecycle.

## Decisions already made (do not re-litigate without Abhi)

| # | Decision | Consequence |
|---|---|---|
| 1 | **Merged from the start** — sessions and chat share one architecture; shipping is phased | One message model, three thread kinds; no separate "chat feature" and "workbench feature" |
| 2 | **Credentials tiered: BYO subscription default, org Anthropic key as fallback/enterprise tier** | Same UI both tiers; only credential resolution differs |
| 3 | **No key on the device, ever** | Org key lives server-side; inference proxies through our API; device holds only a short-lived revocable token |
| 4 | **No Napster in this system** | Napster stays confined to the voice check-in. Agents here are ours, built on Claude. The @twin-in-chat idea is dropped |
| 5 | **No code reuse from Buzz or grok-build** | Both are Rust, welded to their own stacks (appendices). We run Claude Code's engine; we do not rebuild or fork anyone's |
| 6 | **One engine: the `claude` CLI in headless stream-json mode** | Confirmed working on 2.1.220 (appendix C). The Agent SDK is not used in v1 — the CLI covers both credential tiers with one code path, and the SDK's auth policy points the same way |
| 7 | **Feature scope** (see table below) | Reactions, files, edit/delete, search: yes. Calls: link-out only for now. Presence/typing/read-receipts: never |
| 8 | **Sessions private by default; sharing is an explicit publish, redacted on-device** | Default publish scope: assistant messages + tool-call headlines, through `redact.cjs` first. Not file bodies, not the member's prompt history. Sharing publishes transcript-derived content, so the About-page copy changes when share ships (phase 2) |

## The thread substrate

One message model, three thread kinds, all on the existing `chat_message`
doc type whose partition key is already the thread:

| Thread kind | `threadKey` | Membership / visibility |
|---|---|---|
| DM (ships today) | sorted pair `a\|b` | share a team, or either party is org staff (owner or admin — `isOrgStaff`, the deliberate "anyone may message an admin" rule) |
| Channel | `channel:<teamId>`, plus `channel:org` for #general and `channel:managers` | team membership via `TeamsService`; the managers channel's membership is exactly those who pass the digest gate |
| Session | `session:<sessionId>` | **visible(member) AND session is shared.** Visibility via `listTeammateIds` / `listManagedBy` / admin, `hideFromPeers` respected. An unshared session has no thread, and its non-existence must not be probeable — teammates already hold `sessionId` in the standard visible-session payload, so the shared check is the gate, not the key's secrecy |

Today's `assertCanChat` is a private, pair-shaped method (it takes
`(actorId, peerId)` and everything downstream builds `threadKeyFor(a,b)`;
the repository's read model is two-party — `toId`, `readAt`). Phase 1
refactors it into a **kind-dispatched thread-membership door** — one function
answering "may this user read/post this threadKey" for all three kinds. That
function is the one door; every read, post, search filter and SSE fan-out
goes through it.

Structural rules — these are acceptance criteria, not descriptions of
current state; each becomes a spec in the phase that ships the behavior:

- Visibility flows through the one door. A thread must never become a fourth
  read path that can drift from `getTeamSnapshot` / `getMemberSnapshot` /
  `getMembersListForDevice`.
- **Chat content never feeds the work layer.** No message text reaches
  reports, stories, digests, insights, or any model call. Messages are not
  work data; a DM influencing a performance story is the product-killing
  failure. A spec on report/digest input assembly pins it.
- **Search is membership-filtered, not merely org-scoped.** An org-scoped
  FTS query would return other people's DMs and hidden members' threads —
  exactly the drifting extra read path the first rule forbids. Search results
  pass through the same thread-membership door as reads; spec-pinned.
- **Presence in chat is the existing signal, not a new one.** The dot beside
  a name mirrors `status:'active'` (live sitting) — already shipped, already
  shown on Team cards, same visibility gates — so chat reveals nothing the
  snapshot doesn't. What stays out: app-open presence (tried and reverted
  once — an app left open all weekend read as active), last-seen timestamps
  (after-hours reconstruction, the recorded non-goal), typing indicators,
  and seen-by. Read state powers your own unread badge and nothing else.
- **Timestamps are server-stamped on receipt.** Ordering and the `?after`
  cursor sort on `createdAt`, and device clocks are tolerated to ±5 minutes
  of skew — a client-stamped time would reorder conversations and silently
  drop messages past a poller's cursor. The device's clock is never trusted
  for ordering.
- **Reply threads are in** — Slack-style, on any message in any thread kind,
  via `replyTo` plus a thread view. Excluded is only the forum shape:
  threads-inside-threads and Buzz-style forum channels.
- `convert-message-to-task` extends from DMs to channels and session threads
  unchanged — this join into tasks/notifications is a differentiator, keep it
  prominent.

## The session runner

### Engine

`claude -p --output-format stream-json --verbose`, spawned from the desktop
main process — a sibling of `claude-cli.cjs` sharing `locateBinary` and
`childEnv`. Long-lived child per session; line-delimited JSON parsed in main;
events forwarded to the renderer over new `workbench:*` IPC channels — which
must be added to the renderer↔main channel allowlist in `main.cjs` and to
the `preload.cjs` bridge, not just emitted (`live:delta` precedent).
Follow-ups resume via `--resume <sessionId>` (the id arrives in the stream's
init event). Stop button sends SIGINT, escalates to SIGKILL; orphans killed
on quit. No fixed timeout — the 90s default is for one-shot calls, not
interactive sessions.

Measured behaviors the renderer must handle (appendix C): `system` events
including the member's own SessionStart hooks firing inside the session
(their `.claude` config loads — a feature, and a latency note); a structured
auth failure (`error:"authentication_failed"`, `terminal_reason:"api_error"`)
that must render as "sign in to Claude", never as a dead session; a final
`result` event carrying `total_cost_usd` and per-model usage.

**Pattern source, decided (verified 2026-08-05): `vicmaster/coide`, and only
that one.** The workbench is a tab inside our existing Electron shell, so no
external app can be a *foundation* — but coide's renderer is liftable. It is
MIT (safe to copy into a commercial product), Electron+React over the Claude
Code CLI, runs on the member's own subscription (matches no-shared-key), and
ships the exact four patterns we need behind a clean `claude:*` IPC boundary:
permission dialog, streaming render, **Monaco diff with accept/reject/revert**,
and a searchable session list. Caveat: immature (9 stars, ~6 weeks quiet) —
vet and harden, don't depend on it. It drives the CLI through a PTY where we
chose structured stream-json; if the headless permission spike disappoints,
the PTY route is the recorded fallback.

Three other GUIs were surveyed and rejected so nobody re-checks them:
`DonutsDelivery/simple-code-gui` is actively maintained with good multi-session
patterns but is **PolyForm Noncommercial — copying its code into a commercial
product is barred**; study only. `icebear0828/clio` is MIT but terminal-only
(no renderer to lift) and API-key-based (wrong auth model). `aaddrick/
claude-desktop-debian` is not a Claude Code GUI at all — a Linux repackage of
the official chat app. Only coide changes the plan.

**Which client does what.** Chat — channels, DMs, mentions, reactions, files,
search — is identical on web and desktop; it is server-stored messages behind
the one door, so both clients are front-ends over the same API. *Running* an
agent session is desktop-only (a browser cannot spawn the CLI, read the
filesystem, or run tools on the machine). But a *shared* session thread is
ordinary chat: a teammate on the web reads it and posts into it exactly like a
channel. Only the driver of a session must be on desktop; everyone
collaborating around it can be on either. The web is not missing session
threads, only the act of driving one.

### Permissions

Headless mode does not prompt; it denies non-allowlisted tools.

- v1: `--permission-mode acceptEdits` behind explicit per-project consent
  ("the agent may edit files in this project"), Bash gated by a member-edited
  allowlist (`--allowedTools`/`--disallowedTools`). A denied tool surfaces in
  the member's view as a "blocked — allow in settings?" card.
- v1.1: real mid-run approval via `--permission-prompt-tool` backed by a
  local MCP tool the main process hosts.
- `--dangerously-skip-permissions` is never shipped, not even behind a flag.

### The cwd invariant — test-pinned before anything ships

Generation calls (story, report, titles, narration) keep the metrics-excluded
scratch cwd. **Only member-initiated workbench sessions get a real project
cwd.** Their transcripts then land in `~/.claude/projects` and flow into
metrics, reports and stories with zero new ingest — that is the point: the
work self-reports. Drift in either direction is the original
self-inflation bug or invisible work; a test holds the line.

Project picker offers repos the scanner already knows (same `repoRootOf`
identities) plus a browse button. No free-text paths.

### Credential resolution — one spawn, two tiers

| | Tier A — BYO subscription (default) | Tier B — org key (enterprise) |
|---|---|---|
| Who | Members with their own Claude plan | Members without one, in orgs that entered an Anthropic key |
| Env | Strip `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `CLAUDE_CODE_OAUTH_TOKEN` (exactly today's `childEnv`) — forces the member's login | `ANTHROPIC_BASE_URL` → our inference proxy; `ANTHROPIC_AUTH_TOKEN` → short-lived Ropeteam-minted token. The org key never leaves the server |
| Cost | Member's plan; free to the org | Org's Anthropic bill, metered and capped by us |
| Requires | `claude` installed and signed in | `claude` installed (no login needed); org key configured by an admin |

Resolution order: member signed in → tier A; else org key present → tier B;
else the workbench explains what to install. Both tiers still require the
Claude Code binary on the machine — we locate it, we never bundle or
distribute it.

### The inference proxy (tier B, phase 5)

- **Allowlist exactly `POST /v1/messages`, with `stream:true` forced;
  everything else 404s.** A path-agnostic passthrough would hand the proxy
  token the whole Anthropic API on the org's key — including the Batches API,
  whose asynchronous billing never appears in the response the proxy meters
  (caps bypassed) and whose inputs persist at Anthropic (trust copy broken).
- Streaming end to end — Node's fetch drops idle sockets at 300s and we have
  the digest scar to prove it; a passthrough keeps bytes moving.
- **On client disconnect, the proxy keeps draining upstream** to capture the
  final usage event (accumulated deltas as the fallback meter) — dropping the
  socket before `message_stop` must not dodge the caps, because Anthropic
  bills for what was generated either way.
- Token mint: a device-signed route issues a short-lived (≈1h) proxy token
  bound to memberId+org. **The proxy validates membership `tokenVersion` per
  request** — revocation is the per-request check, not token expiry; an
  offboarded member loses inference immediately, and the ≈1h lifetime is only
  the outer bound on a stolen token whose membership still validates.
- Metering at the proxy from response usage — token counts and model, never
  content. Per-member and per-org caps and alerts enforced here, which makes
  them unbypassable by construction; over-cap returns 429 and the workbench
  says so plainly. The proxy does not persist prompt or response bodies, and
  the trust copy states exactly that: usage recorded, content not.
- Org key storage: encrypted server-side following the existing integrations
  precedent (Gmail/Jira token store).
- Capacity note: many long-lived streams against a single Railway instance —
  measure concurrent-stream headroom before GA, and this is the feature that
  finally justifies Sentry/metrics from PENDING.md's debt list.

### Anthropic terms and naming — settle before tier decisions ship

The Agent SDK docs state third-party products may not offer claude.ai login
without prior approval; API-key auth is the sanctioned path. Consequences:

- **Tier B is the officially sanctioned model.** Nothing to ask permission
  for beyond normal Commercial Terms.
- **Tier A is defensible only as "Ropeteam launches your locally installed
  Claude Code"** — the same footing as today's story generation, where the
  member installed and authenticated their own CLI and we invoke it. Have the
  approval conversation with Anthropic before marketing the workbench on
  subscription auth; do not silently assume.
- Branding: "Powered by Claude" and "Claude Agent" are allowed; **"Claude
  Code" as a product label is not.** In-product copy says the workbench is
  powered by Claude.

## Sharing a session

Private by default. An unshared session behaves exactly like today: local
transcript, only the usual title/summary/totals sync, and **no thread exists
at all** — the server refuses thread reads and posts for an unshared
session, so neither its content nor its existence leaks.

Sharing is a deliberate publish — closer to opening a PR than flipping a
visibility toggle. The member sees precisely what is being posted as it is
posted. What publishing means, exactly:

- **Scope:** the agent's assistant messages and tool-call headlines ("edited
  `report.service.ts`", "ran `pnpm test`"). Not file bodies, not diffs, not
  the member's prompt history.
- **Everything published passes through `electron/redact.cjs` on the device
  first** — it exists, 19 tests, strips vendor keys, JWTs, bearer headers,
  key=value secrets, URL userinfo, PEM blocks, high-entropy tokens. This is
  load-bearing, not optional: tool headlines are command lines, and command
  lines carry secrets (`psql postgres://user:pass@…`, `curl -H
  'Authorization: …'`); assistant text can quote file contents back while
  debugging. Redaction is a safety net, not a guarantee — which is exactly
  why the About-page copy moves in phase 2 (below), the same reasoning
  CLAUDE.md records for full-detail sharing.
- **System and error events never publish.** A teammate watching a shared
  thread sees neutral status only — "running", "paused", "waiting on the
  member" — never upstream error text, per the copy rule (never a machine, a
  CLI, a device, a sync, a snapshot, or an HTTP status). The member alone
  sees the real error ("sign in to Claude", "blocked — allow in settings?").
- **Transport:** the member's machine is the publisher, through the
  device-signed envelope. The route verifies the envelope's `memberId` owns
  the session and that the session is shared. All device writes — sync
  batches, heartbeats, thread posts — go through **one serialized envelope
  queue in the main process**, because the protocol's per-device `seq` is
  strictly monotonic and a second concurrent writer would 409 against the
  sync loop. If the queue's latency ever hurts liveness, a per-channel seq
  namespace is the recorded fallback; "just post concurrently" is not.

### Teammates in the thread — and the injection firewall

Teammates with visibility can open a shared thread, watch live over SSE, and
post into it — questions, redirects, handoffs. The member driving the
session sees teammate messages in their workbench view. In v1 the member's
desktop polls the open thread at the web's proven 8s cadence while the
session is shared and running (device-door SSE is v1.1), so a redirect
arrives usably fast — and stated plainly: under `acceptEdits`, an edit may
land before a redirect is read. That is the trade of live collaboration with
a permission mode the member chose.

**Teammate messages never enter the agent's context automatically.** This is
the injection firewall and it is spec-pinned like the visibility door: a
shared thread is writable by everyone with teammate visibility, and "post a
message" must never be a route to executing text on the member's machine
under the member's credentials. A teammate's message reaches the agent only
when the member explicitly forwards it ("send to agent"), and forwarded text
is wrapped as untrusted quoted input, not as the member's own instruction.

### Unshare, retraction, and lifecycle

- **Unshare** stops future publishing. Already-published messages remain
  readable — and honestly: SSE cannot recall what teammates have already
  received. The UI says so.
- **Retraction** deletes the session, its screenshots, and the entire thread
  — including teammate messages. The member is warned before confirming
  ("this also deletes N messages from teammates").
- **Erasure intents delete the thread; capacity ageing does not.** The
  history floor (`ROPETEAM_HISTORY_FROM`) deletes threads with their
  sessions — a thread describing erased work defeats the erasure. But a
  session ageing past `MAX_SESSIONS_KEPT` (a 75-slot ring, capacity not
  intent) keeps its thread: teammate conversation is not destroyed because a
  buffer rolled. The orphaned thread falls under ordinary org chat
  retention, with the session link marked unavailable.
- **Member leaves the org or is flipped to `hideFromPeers`:** thread access
  follows the visibility door at read time — peers lose it with the member;
  managers via `listManagedBy` and admins retain per the standard rules.
- Cost totals may appear on the session thread header: cost beside work is
  allowed (peers already receive per-session `costUsd` today); cost beside a
  name never is.

## Transport

- One SSE endpoint (`@Sse`, org-scoped) fed through a **bus interface** —
  in-process `EventEmitter2` (already driving task events) on one instance,
  Redis pub/sub behind an env flag for the day a second instance or ~2k
  concurrent streams arrive. See "Architecture for scale".
- **Web: a fetch-based SSE reader, not native `EventSource`** — EventSource
  cannot send an `Authorization` header, this API has no cookie session, and
  tokens never go in query strings (they would land in access logs).
  Reconnect resumes via the existing `?after` cursor; the 8s/30s polls stay
  as automatic fallback.
- **Revocation reaches live streams.** `tv` is checked on connect *and* the
  stream is severed when the membership `tokenVersion` bumps (emitter hook;
  a periodic re-check as belt-and-braces) — role removal and `hideFromPeers`
  flips take effect in seconds, not whenever the socket happens to die.
- Desktop: keeps polling in v1 through `sync.cjs` (plus the 8s open-thread
  cadence while a shared session runs); a device-signed handshake that mints
  a short-lived stream token is the v1.1 refinement — and at scale it is
  load-bearing, not cosmetic (see below: the desktop's 30s poll alone is
  ~167 req/s at 5k members).

## Architecture for scale

Written against a resilience target of **~5,000 members across ~200 orgs**,
using facts measured in-repo (pg pool `max 20`, 2s connect / 5s statement
timeouts, sized for Railway's ~100-connection plan; one Railway replica;
Node heap capped at 512MB in the Dockerfile; throttle 120 req/min per IP;
three indexes on the doc store) and adversarially reviewed the same way as
the rest of this doc. Estimated workspace load at target: ~200k chat
messages/day (2–3/s sustained, ~100/s bursts), low tens of agent-thread
posts/s, a few thousand concurrent SSE streams, low hundreds of concurrent
proxied inference streams.

**Postgres stays, and it is not close.** Sustained write load is three
orders of magnitude below where Kafka-class infrastructure earns its ops
cost; Buzz runs all of Slack-shaped chat plus full-text search on plain
Postgres and formally rejected a separate search service; and the doc
store's fail-closed org-scoping injection is worth more than any datastore
swap. What actually fails first is query shapes and the connection budget —
so those are the decisions below. (Our PG version is unpinned — floor is 15
via `security_invoker`; pin and verify the Railway version before phase 3.)

### Data

- **One row per message, forever.** Appending into a JSONB array doc
  rewrites the whole doc per message, hits TOAST within a few hundred
  messages, and breaks both the cursor and per-message FTS — the 400KB
  snapshot lesson generalizes.
- **Chat stays in the doc store initially; the dedicated partitioned table
  is a planned exit, not a rescue.** Trigger: ~10M chat rows — which at full
  target scale is only ~50 days away, so the partition shape (org-hash vs
  time-range, what stays pk) gets designed in phase 3, not discovered in an
  incident. The latency trigger (p95 thread read > 50ms) only exists if
  something measures it: **a request-duration histogram ships with phase 1**
  (a log-line percentile is enough) or that trigger is fiction.
- **Cursors are composite `(createdAt, id)`, never `createdAt` alone**
  (phase 1). Timestamps are millisecond-precision and same-ms collisions are
  routine at burst rates; strict `>` silently skips tied messages and `>=`
  duplicates them. `?after` is the correctness backbone of every resync in
  this design, so this is substrate, not polish. The partial index matches:
  `(org_id, pk, (doc->>'createdAt'), id) WHERE type='chat_message'` — and
  thread reads filter **pk** (the query today filters `doc->>'threadKey'`,
  which no index serves; they are the same value).
- **The inbox is membership docs, not an OR-scan.** Today's thread list
  (`listInvolving`) is an unindexable `fromId OR toId` over the org's whole
  chat corpus with a sort — a 500-person org writes ~7M rows/year, which
  meets the 5s statement timeout head-on. Per-user thread-membership docs
  (threadKey, lastMessageAt, read cursor) make inbox, unread and mark-read
  bounded reads — replacing today's unbounded `listUnread` and
  2-queries-per-message `markRead` while the pair-shaped repository is
  rebuilt in the door refactor anyway.
- **FTS**: partial GIN `WHERE type='chat_message'` — snapshot-doc churn
  never touches it, so write amplification is confined to chat inserts.
  Search gets its own timeout and LIMIT discipline (the global 5s
  statement timeout is the wrong bound in both directions), and the GIN
  pending list / autovacuum on the shared table goes on the watch list.

### Fan-out

- **Bus seam from day one**: fan-out speaks to an interface — in-process
  `EventEmitter2` on one instance, Redis pub/sub behind an env flag — turned
  on when a second API instance exists or SSE concurrency passes ~2k.
- **The door is checked at subscribe time, cached per connection, and
  invalidated by events** (tv bump, team change, `hideFromPeers` flip), with
  a periodic re-check as belt-and-braces. The one-door rule is about
  authority, not query placement: evaluated per delivered event it would be
  500 DB checks per message in a 500-member channel — 5,000 q/s against a
  20-connection pool at 10 msg/s.
- **Mentions fan out in one statement, off the request path** (phase 3).
  Notification writes are one awaited insert per recipient today; @channel
  in a 500-member org must become a single multi-row insert with async
  delivery, and @channel is permission-gated in channels above ~50 members —
  the amplification is per-recipient, so per-user post limits never bound it.

### SSE

- The poll-replacement arithmetic, verified: 5k clients polling at 8s is
  ~625 req/s of JSONB reads; 5k idle SSE sockets are ~100–250MB — trivial
  for one instance, though the 512MB heap cap gets revisited for the
  SSE-heavy deployment.
- **A deploy is a reconnect storm, and it must be shaped**: every deploy
  severs every stream on a replace-style rollout onto a cold cache. The SSE
  `retry` field carries randomized 30–60s backoff, reconnect resync rides
  the composite cursor as an index-only read, and ~3 streams/user caps the
  ceiling. Unshaped, 3k clients × 3 queries in 5s is ~1,800 q/s demanded of
  a pool that queues at 2s — a self-sustaining outage after every deploy.
- Per-IP throttling (120/min) meets corporate NATs badly once whole teams
  chat from one egress IP — authed routes move to per-user throttle keys
  when chat ships.

### The proxy role

- Separate Railway deployment of the same codebase (role env var): API
  deploys never kill minutes-long agent streams, and the two scale
  independently. The in-process TTL reaper runs **only in the API role** —
  the code's own comment says N replicas mean N identical DELETEs, and the
  proxy is the second replica arriving.
- **Metering checkpoints to Postgres every ~30s of stream**, reconciled at
  stream end. Purely in-memory accumulation repeats the voice tool-session
  lesson: a proxy deploy would silently lose the metering for every
  in-flight stream while Anthropic bills for what was generated. Until
  checkpointing exists, proxy deploys happen in quiet windows — the same
  operational rule voice already lives by.

### Backups — phase-blocker, stated precisely

Chat messages are the **first data that exists only in our Postgres**;
everything else re-syncs from member desktops. "Railway PITR" was an
assumption, not a fact — Railway's backup story is likely scheduled volume
snapshots, which puts the floor at ~24h loss of the only copy. Before phase
3 ships: verify what the plan actually provides; if snapshot-only, add
WAL-level archiving (wal-g/pgBackRest into the existing R2) or move to a
managed Postgres with real point-in-time recovery — **and run a restore**. A
snapshot never restored is not a backup.

### What we are deliberately not doing

No Kafka, no microservices beyond the proxy role, no separate search
service, no NoSQL, no premature Redis. Every one of these was checked
against the load model and loses to boring Postgres at this scale; the
danger at 5k users is over-architecture, not under.

## Architecture decisions (canonical list)

The one place to look before implementing. Each has a reason and a
reversal/trigger; the surrounding sections carry the detail.

| # | Decision | Why | Reverse / trigger |
|---|---|---|---|
| A1 | **Postgres, existing JSONB doc store, one row per message** | Inherits fail-closed org-scoping for free; load is 3 orders below where anything else earns its ops cost | Dedicated partitioned table at ~10M chat rows (shape designed in phase 3) |
| A2 | **One engine: `claude` CLI headless `stream-json`, not the Agent SDK** | One code path serves both credential tiers; no new dependency; SDK docs tell other-language callers to spawn the CLI anyway | If headless permission control disappoints, coide's PTY route is the fallback (still the CLI, not the SDK) |
| A3 | **Two credential tiers, one spawn; org key never on the device** | BYO subscription self-reports into metrics for free; org key is the sanctioned path per Anthropic's terms | — |
| A4 | **Org-key inference proxies through our API as its own Railway role** | API deploys never kill minutes-long streams; caps enforced where they can't be bypassed | — |
| A5 | **Merged substrate: one message model, three thread kinds, one membership door** | The door can't drift into a fourth read path; refactors pair-shaped `assertCanChat` into kind-dispatched | — |
| A6 | **Composite `(createdAt, id)` cursors, server-stamped time** | `?after` is the correctness backbone of every resync; ms-ties silently lose or dup messages otherwise | — |
| A7 | **Fan-out behind a bus seam** (EventEmitter2 → Redis behind a flag) | Single instance now, second instance later without a rewrite | Redis on at 2nd API instance or ~2k concurrent streams |
| A8 | **SSE replaces polling at scale**; fetch-based reader, `tv`-severed, jittered reconnect | 5k clients polling at 8s is ~625 req/s of heavy reads vs holding idle sockets | Desktop stream token (v1.1) is load-bearing, not cosmetic |
| A9 | **Sessions private by default; sharing is an explicit publish**, redacted on-device; system/error events never publish | Preserves the local-first promise until the member chooses otherwise | Copy changes ship with the share phase, not later |
| A10 | **Injection firewall: teammate text never auto-enters the agent's context** | A shared thread is writable by ~everyone visible; a message must never become code executed on the member's machine | Only the member's explicit forward, wrapped as untrusted input |
| A11 | **Proxy allowlists `POST /v1/messages`, forces streaming, checkpoints metering to Postgres** | Path-agnostic passthrough leaks the whole API on the org key; in-memory-only metering repeats the voice tool-session loss | — |
| A12 | **Backups graduate to a phase blocker with a tested restore** | Chat is the first data existing only in our Postgres | WAL-level archiving or managed PITR before phase 3 |
| A13 | **No Napster here; no code reuse from Buzz or grok-build** | Napster stays voice-only; both vendors are Rust welded to their own stacks | grok-build stays a candidate *observed* tool (demand-gated) |

## Security double-checks

Every invariant below is enforced at a named point and pinned by a named
test written in the phase that ships it. This is the review checklist for
the whole feature — an implementer ticks these, a reviewer re-checks them,
and a security-auditor pass runs against them before each phase merges.

| # | Invariant | Threat it blocks | Enforced at | Pinned by |
|---|---|---|---|---|
| S1 | Thread read/post/search all resolve through the one kind-dispatched door | A fourth read path drifting from the three snapshot doors | `ThreadAccess.assert()` (the refactored `assertCanChat`) | door spec — every kind incl. unshared-session refusal |
| S2 | An unshared session has no thread; reads and posts for it are refused, and its existence is not probeable | Teammates already hold `sessionId`; a private session leaking via thread existence | door: session kind requires `visible(member) AND session.shared` | door spec — POST to an unshared session's threadKey → 403, not 404-vs-200 oracle |
| S3 | A device thread-post envelope must prove `memberId` owns the session | A signed device posting into someone else's session thread | device-post route ownership check | share-pipeline spec |
| S4 | Teammate messages never enter the agent's `--resume` context automatically | Prompt injection → tool execution on the member's machine with their creds | runner: only an explicit "send to agent" forwards, wrapped as untrusted quoted input | injection-firewall spec |
| S5 | Everything published passes `redact.cjs` on-device before the envelope | Secrets in Bash command headlines / echoed file bodies reaching teammates | on-device redaction in the publish path | redaction spec — key/JWT/bearer/PEM cases |
| S6 | System and upstream-error events never publish to a shared thread | Raw CLI/HTTP error text in peer-visible copy (manager-copy rule) | publish scope filter (assistant + tool headlines only) | publish-scope spec |
| S7 | Proxy accepts only `POST /v1/messages`, forces `stream:true`, everything else 404s | Org key used against Batches (async billing dodges caps, inputs persist at Anthropic) | proxy route allowlist | proxy cap spec |
| S8 | Proxy validates membership `tokenVersion` per request and checkpoints usage | Offboarded member keeping org-billed inference; deploy losing the meter mid-stream | per-request `tv` check; ~30s usage checkpoints | revocation spec (offboard mid-stream), cap spec (deploy mid-stream) |
| S9 | Live SSE streams are severed on `tokenVersion` bump / `hideFromPeers` flip | A stream opened before removal keeps delivering org events | emitter hook + periodic re-check | revocation spec |
| S10 | The org key never leaves the server; the device holds only a short-lived minted token | A stolen 0600 device key becoming a billing credential | tier-B env sets `ANTHROPIC_BASE_URL` + minted token, never the key | credential-seam spec |
| S11 | The metrics-cwd invariant holds: only member sessions get a real cwd | The app's own generation inflating member metrics (original bug, reversed) | runner cwd resolution | cwd-invariant spec |
| S12 | Search is membership-filtered, not merely org-scoped | An org-scoped FTS query returning others' DMs and hidden members' threads | search query joins the door | search-door spec |
| S13 | Chat content never reaches report/story/digest/insight/model inputs | A DM steering a performance story | report/digest input assembly | chat-never-feeds-reports spec |
| S14 | Purge and retraction delete message blobs, not just rows | Orphaned R2 objects surviving a purge | purge path deletes objects | purge-deletes-blobs spec |
| S15 | `@channel` in a large channel is permission-gated; agent pings about a `hideFromPeers` member are suppressed | Fan-out amplification; leaking hidden work via a ping | mention resolver; ping suppression | fan-out spec |

## Feature scope (decided)

| Feature | Verdict | Notes |
|---|---|---|
| Channels + DMs + session threads | Yes — the substrate | Three thread kinds, one model, one membership door |
| @mentions | Yes | Wires the existing unused `mention` notification kind; resolvable only against visible members |
| Reactions + emoji | Yes | Unicode picker + reaction records; no custom emoji economy |
| File & image send | Yes | Extend the **screenshot R2 pattern** (`shot-storage.service.ts`: presigned 15-minute reads, visibility-gated) — not the Azure `BlobService`, which is twin media on a different lifecycle. Gate = thread membership; modest size cap; purge deletes blobs |
| Message edit/delete | Yes | Edited marker; deletes honored in retention and purge |
| Search | Yes, incremental | Postgres FTS over the doc store, **filtered through the thread-membership door** — org scope alone would leak DMs and hidden members' threads |
| Group calls / huddles | Not v1–v2 | "Start a call" drops an external link into the thread. Real audio = media infra (vendor like LiveKit later, on demand). The differentiated version — voice around a live session thread — is recorded as a later idea, not scoped |
| Link previews | Defer | SSRF surface for little value |
| Status messages, apps, canvases, screen share | Out | Not the product |
| Presence dot | Yes | Mirrors `status:'active'` (live sitting) — no new signal, same visibility gates |
| App-open presence, last-seen, typing, read receipts | **Never** | Recorded non-goals. Last-seen is after-hours reconstruction; seen-by is a pressure mechanic in a manager-member chat; app-open presence already shipped once as a bug |

## Agents in the room (ours, on Claude)

- **The digest posts itself (phase 4) — into the managers channel, not
  #general.** The digest is a manager-gated artifact (`assertCanReadDigest`:
  org staff + managers), full of spend figures and per-member findings;
  posting it org-wide would hand peers manager-only content and break
  cost-never-beside-a-name. The auto-provisioned `channel:managers` has
  exactly the digest gate as its membership, so the post and its Overview
  link land only where the reader can follow them. Whether any peer-safe
  subset ever posts to team channels is a separate product decision, not
  assumed. Server-side text that already exists — zero new model calls;
  env-gated until proven.
- **Report-ready pings**: notification into the managers channel when a
  member's weekly report lands — the notification, never the content; copy
  follows the full rule (never a machine, a CLI, a device, a sync, a
  snapshot, or an HTTP status). **Pings about a `hideFromPeers` member are
  suppressed from any peer-visible surface** — announcing that a hidden
  member's report just landed would leak exactly what the flag hides.
- Agent messages carry an agent chip, are attributed, rate-limited
  server-side, and logged. Agents never DM first and never post into threads
  they weren't invited into.
- Open decision: a server-side agent needs a credential, so any *generative*
  agent behavior (beyond posting existing text) runs on the org key where one
  exists, else stays on the manager-machine path the digest uses today.

## Privacy, trust, and the copy that must move

- The three shipped promises: desktop About — "Local-first. Raw transcripts
  and prompts physically never leave this machine" — now at
  `ropeteam-app/app/src/components/Home.jsx:379` (the line drifted from the
  :366 CLAUDE.md records; original project copy, present in the initial
  commit), the homepage trust section, and the homepage FAQ.
- **Phase 2 (share) already breaks the literal promise** — published
  assistant messages are transcript-derived content, however redacted. The
  copy therefore changes in the same change as share, not with the proxy:
  the boundary stated crisply is "your sessions stay on this machine unless
  *you* share one; sharing posts the agent's messages and action summaries,
  redacted, to teammates you choose."
- **Phase 5 (org key) changes it again**: workbench work on the org key runs
  through Ropeteam's relay — usage recorded, content not stored. Same rule:
  copy ships in the same change, all three places. A stale promise is worse
  than never having made it.
- Admins cannot read others' DMs through any surface; the staff bypass in
  `assertCanChat` is for *membership* (anyone may message an owner/admin),
  never for reading others' content. Operator-level DB access exists (same
  as every doc in the store) — the trust page says "your admins can't read
  your DMs", not "nobody can".
- Retention: org-configurable. **Phase 3 extends the admin purge endpoint**
  (today it deletes synced activity only) to cover chat messages and their
  blobs. The web's ⌘⇧K opens the purge panel; note the desktop already binds
  Cmd+Shift+K to "Log a Check-in…" — a desktop purge surface needs a
  different shortcut. Chat and files enter the DPA scope alongside the
  pending Napster sub-processor work — decide the retention default with
  that.
- Seats unchanged: chat and workbench are capabilities of a membership.

## Phases

Merged-from-the-start means the architecture is merged — one substrate, one
message model, one credential seam — not that everything ships at once.

**Build log — what is on `feature/workspace` today (2026-08-05).** All three
repos carry a `feature/workspace` branch; nothing is merged or deployed.

| Landed | Where | Verified by |
|---|---|---|
| Kind-dispatched `ThreadAccess` door (S1/S2); DM rule preserved and now routed through it; session threads refused until sharing exists | api | 16 specs |
| Three thread kinds on one message model; composite `(createdAt,id)` cursors; server-stamped `createdAt`; `send` delegates to `postToThread` | api | 6 specs |
| Thread headers + per-user membership docs; bounded single-partition inbox; read cursors; unread by inequality | api | 8 specs |
| Chat reads hit the partition key + a partial index; chat index in the boot DDL | api | typecheck + suite |
| Device-signed chat routes (`chat-inbox`/`-thread`/`-post`/`-read`) — actor always from the signature | api | suite (604) |
| **Workbench**: streaming `claude` runner in the REAL project cwd, normalized events, SIGINT→SIGKILL stop, project picker from known repos, rail tab | app | 12 specs incl. the cwd invariant |
| Chat on the desktop over the device door | app | build + hooks + undef |
| Chat page (channels, DMs, shared sessions), API client, route, rail entry | web | `pnpm build` (tsc) |

Verification at time of writing: api `pnpm check:all` clean and **604/604**
tests; app builds, `check:hooks` and `check:undef` clean, **111** desktop tests
across 10 suites; web `pnpm build` clean.

| Phase | Scope | Verify (specs written in-phase; none exist yet) |
|---|---|---|
| 0 ✅ | Spike: stream-json mechanics, auth-failure shape, SDK auth policy (appendix C) | Done — results baked into this doc |
| 1 | Thread-membership door refactor (kind-dispatched, replaces pair-shaped `assertCanChat`) + substrate (channel/session threadKeys, reactions model, mention wiring, server-stamped `createdAt`, composite `(createdAt,id)` cursors, per-user thread-membership docs, partial indexes, request-duration histogram) + desktop workbench, **private only** (runner, stream UI, permission cards, resume). Credential seam built, tier A only | cwd-invariant spec; door spec (all three kinds, incl. unshared-session refusal); cursor spec (same-ms ties); `check:hooks` + `check:undef`; `pnpm check:all && pnpm test` |
| 2 | Share pipeline (device-signed thread posts through the serialized envelope queue, on-device redaction) + SSE (fetch-based, tv-severed, jittered reconnect backoff, subscribe-time door cache) + thread views web/desktop + **About/homepage/FAQ copy change ships here** | Redaction spec (headlines + assistant text); injection-firewall spec (teammate text never auto-enters agent context); publish-scope spec (system/error events never publish); live-watch demo |
| 3 | Channels, DMs unified into the new surface, files (R2 pattern), search (membership-filtered, own timeout), edit/delete, reactions UI, purge extension to messages+blobs, batched mention fan-out, per-user throttle keys, **verified WAL-level backups before ship** | chat-never-feeds-reports spec; search-door spec; purge-deletes-blobs spec; a tested restore |
| 4 | Digest self-post to managers channel + report pings (hideFromPeers-suppressed) | Copy review against the full manager-copy rule |
| 5 | Tier B: org-key vault, streaming proxy as its own Railway role (POST /v1/messages only, stream forced, drain-on-disconnect metering with ~30s usage checkpoints to Postgres, per-request tv, reaper off), token mint, caps/alerts, **second copy change in the same change**, Anthropic conversation concluded | Proxy soak (long streams); cap spec incl. disconnect, deploy-mid-stream, and batch-refusal; revocation spec (offboard mid-stream) |
| — | Demand-gated: grok-build session reader (existence check first), Buzz/Slack outbound digest bot, calls vendor | Each gates on a measured trigger, not enthusiasm |

Branch discipline: all of this lands on `feature/workspace` (mirrored
branch name in `ropeteam-app` and `ropeteam-ui` when code starts there);
merge and deploy only when finished.

## Non-goals

- No server-side execution of agent tools — tools run on the member's
  machine, always. The proxy relays inference, nothing else.
- No manager-facing "watch any member live" — watching requires the member's
  explicit share. That is the line between collaboration and surveillance.
- No E2EE claims we don't implement.
- No embedding of Buzz's SPA, no hosting of their relay, no Nostr identities,
  no fork of grok-build, no bundling of anyone's binaries.
- No general-workspace ambitions (canvases, git forge, app marketplace).
  Chat exists here because the conversation about the work belongs next to
  the picture of the work — the moment it competes with the picture for
  attention, scoping has failed.

## Open questions

1. Anthropic approval for tier A framing; branding copy ("Powered by
   Claude") — before the workbench is marketed, not before it's built.
2. Publish-scope default (assistant text + tool headlines, redacted) —
   adopted; Abhi may widen (diffs) or narrow (headline-only).
3. Retention default — decide with the DPA work.
4. Surface naming on the rails (working assumption: "Workbench" to run,
   "Chat" to talk, one shared substrate underneath).
5. Digest-agent credential when generative behavior arrives (org key vs
   manager machine).
6. Whether any peer-safe digest subset should ever post to team channels
   (v1 answer: no — managers channel only).
7. **The device `chat-post` route is not idempotent** (found in review). Only
   `/sync` advances the per-device `seq` high-water mark, so the guard's
   replay/duplicate-suppression cannot fire for chat writes: a retried envelope
   after a lost response posts the message twice, and a captured envelope can be
   resubmitted for the 5-minute skew window. The fix is to record the seq for
   device WRITE routes the way `/sync` does — deliberately not half-done here,
   because doing it wrong would break the sync loop's own sequencing.
8. **Two read-state models coexist.** The widget's per-message `readAt` and the
   inbox's per-membership `readCursor` never update each other, so reading on
   one surface does not clear the badge on the other. Resolve when the web
   widget is retired in favour of the Chat page (its own phase-3 item) rather
   than syncing two models that should be one.
9. **Mention validation cannot reuse the door as-is** (found during build): the
   door's staff short-circuit reads the *ambient caller's* role, so
   `assertCanAccess(mentionedUser, thread)` would pass whenever the *poster* is
   staff, regardless of whether the mentioned user is in the thread. Valid
   mention targets must come from actual thread-membership enumeration (team
   roster for a channel, the peer for a DM), which is the per-user
   thread-membership-doc slice. Mentions therefore land after that slice, not
   before it. @channel fan-out (batched insert, size-gated per S15) is a
   separate phase-3 scale item.

---

## Appendix A — Buzz research (verified 2026-08-04)

Block, Inc.'s open-source "hive mind communication platform" at
github.com/block/buzz: Slack-like chat (channels, threads, DMs, huddles,
canvases) plus a git forge plus an agent runtime, built on Nostr. Apache-2.0
(LICENSE diffed against canonical). 22.3k stars, 82 contributors, public
since ~mid-July 2026, near-daily releases. Rust/Axum relay + Postgres 17 +
Redis + S3; Tauri desktop, Vite/React web, Flutter mobile WIP. Agents are
members with their own keypairs, driven through an ACP harness — Goose,
Codex, and Claude Code all plug in; BYOK, no hosted inference. Formal
multi-tenancy spec mechanized in TLA+ and Tamarin. Hosted offering exists
with no published pricing.

**Why we didn't adopt it as our backend** (re-evaluate if these change):

1. Identity is secp256k1 Nostr keypairs only — no OIDC/SAML/JWT bridge
   anywhere; we would custody a second identity per member.
2. OSS multi-tenancy is a merged spec, not a shipped path — provisioning
   runs through Block's non-OSS Builderlab service; self-hosting is one
   community per deployment today.
3. No embed story — standalone SPA and Tauri app, no iframe/SDK; our desktop
   has no webview usage anywhere and `contextIsolation` on, so embedding a
   foreign SPA would mean opening a surface that today simply doesn't exist.
4. Trust conflicts — native DMs are operator-readable plaintext, presence
   has no off-switch for humans, no retention/export tooling, and no rate
   limiting is enforced (their own limitations table).

What we took instead: agents-as-members (built session-first on our rails),
self-only read state as policy, Postgres-FTS-is-enough validation, and the
outbound-bot integration shape (a Ropeteam keypair posting digests into a
customer's Buzz community — demand-gated, same shape as a future Slack app).

## Appendix B — grok-build research (verified 2026-08-04)

xAI's coding agent CLI/TUI at github.com/xai-org/grok-build: Rust workspace
(~65 crates), Apache-2.0, 24.1k stars, public since 2026-07-16 as a
**bot-synced mirror — issues/PRs disabled, no external contributions**, no
GitHub releases (binaries via x.ai installer + auto-updater). Consumer
SuperGrok OAuth on the member's machine; provider-agnostic (can drive the
Anthropic Messages API); deep Claude Code compatibility — reads `.claude`
settings/skills/CLAUDE.md, imports Claude transcripts, and its headless
`streaming-messages-json` output is documented as matching Claude Code's
stream-json framing. UI is a Ratatui terminal app — not embeddable; the
sanctioned programmatic surfaces are ACP JSON-RPC and headless stream-json.

**Role for us**: not the engine (members hold Claude subscriptions; grok
sessions would be invisible to our reader; fork economics are terrible), but
a candidate *observed tool*: `~/.grok/sessions/<url-encoded-cwd>/<uuid>/`
holds `summary.json`, append-only JSONL, and a `signals.json` with
pre-aggregated per-session counters — cleaner than Claude's format (their
cwd encoding is reversible). Demand-gated: cheap existence check on the
heartbeat first, parser only when the count is nonzero. Privacy note for the
copy when it ships: grok-build syncs `signals.json` telemetry to xAI under
its own settings — our local-first promise does not govern their binary.
Their monitoring docs (external OTel export, content-free) are prior art in
our product category. Version at research time 0.2.119; the format moves
daily — re-verify at build time.

## Appendix C — Phase 0 spike results (this machine, 2026-08-04)

`claude` 2.1.220 at `~/.local/bin/claude`. Ran `claude -p 'Reply with
exactly: ok' --output-format stream-json --verbose` from a directory named
`ropeteamStoryScratch` (the scanner's own exclusion marker, so the test
never touched real metrics), with the three vendor env tokens stripped to
mirror `childEnv`.

Confirmed:

- Wire format as designed: `system:init` (session_id, cwd, model,
  permissionMode, tool list), message events, terminal `result` event with
  `total_cost_usd`, per-model `modelUsage`, `num_turns`, `duration_ms`.
- The member's own Claude config loads into headless sessions — SessionStart
  hooks fired and emitted `system:hook_started`/`hook_response` events the
  renderer must tolerate; plugins and skills listed in init. Workbench
  sessions inherit the member's real environment, which is a feature.
- Auth failure is structured, not silent: with stale/absent credentials the
  stream still completes, carrying `error:"authentication_failed"`,
  `is_api_error_message:true`, `terminal_reason:"api_error"`, and a
  human-readable message ("OAuth session expired and could not be
  refreshed"). The workbench maps this to a sign-in prompt. This also proves
  the failure mode is real on developer machines — tokens go stale — so the
  sign-in path is first-run UX, not an edge case.
- `apiKeySource:"none"` confirms no key was in play — subscription-only
  resolution behaves as the architecture assumes.
- Agent SDK docs (fetched same day): TypeScript + Python only; other
  languages are told to run the CLI with `-p` — validating the CLI-spawn
  choice; and the auth-policy note quoted in the terms section above.
