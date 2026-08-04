# PRD — Messaging: what to take from Buzz, and how

Status: proposal, nothing built. Research verified 2026-08-04 against the live
`block/buzz` repo (shallow clone at HEAD), buzz.xyz, and our three repos.
Companion doc: `PRD-agent-workbench.md`.

## The ask

Analyze buzz.xyz, whose repo is open source, and plan how to integrate it —
Slack-like messaging plus agents — so Ropeteam is the best app.

## Recommendation, up front

**Do not adopt Buzz as our messaging backend. Take three things from it and
integrate with it at the bot level.**

1. **Grow the chat we already ship.** Ropeteam has a working 1:1 DM module
   (API `chat` module, web `ManagerHelpWidget`, pair-keyed threads,
   convert-message-to-task) that nobody would call a messaging product yet.
   Phase 1 turns it into one: team channels, @mentions, a real push
   transport, and a desktop surface — inside our tenancy, our JWT auth, and
   our privacy posture.
2. **Steal Buzz's actual insight: agents are members of the conversation.**
   Phase 2 puts our existing agents into the room — the digest posts itself
   to the team channel, the twin answers @mentions, report-ready pings land
   where people talk.
3. **Integrate with Buzz the way we'd integrate with Slack.** Phase 3 is a
   Ropeteam bot (its own Nostr keypair) that posts digests and one-pagers
   into a customer's Buzz channel via their CLI/HTTP bridge. Cheap, honest,
   and it works whether the customer runs Buzz, or we later add the same
   output to Slack.

Adopting Buzz wholesale fails on four concrete blockers, detailed below:
identity, multi-tenancy, embedding, and trust posture. None is a criticism of
Buzz — it is five months old and impressive — they are mismatches with what
Ropeteam is.

## What Buzz actually is (verified 2026-08-04)

Block, Inc.'s open-source "hive mind communication platform": Slack-like chat
(channels, threads, DMs, voice huddles, canvases, media) plus a git forge plus
an agent runtime, built on the Nostr protocol. buzz.xyz itself is a teaser
page; the substance is the repo.

| Fact | Detail |
|---|---|
| Repo / license | github.com/block/buzz — **Apache-2.0**, clean (LICENSE diffed against canonical) |
| Health | 22.3k stars, 82 contributors, created 2026-03-06, public since ~mid-July 2026; near-daily releases; 1.1k open PRs (visibly agent-driven development) |
| Stack | Rust/Axum relay speaking Nostr over WebSocket + HTTP bridge; **Postgres 17 + Redis 7 + S3/MinIO**; Tauri desktop, Vite/React web, Flutter mobile (WIP) |
| Agents | The differentiator, and it is deep: agents are members with their own keypairs and audit trails, driven through an ACP harness — **Goose, Codex, and Claude Code** all plug in; model access is BYOK env vars, no hosted inference |
| Agent identity | Owner attestation: an owner key authorizes an agent key; revoke the human and their agents lose access automatically |
| Self-hosting | First-class: docker compose, Helm charts, and a **Railway one-click template** (same platform as our API) |
| Hosted offering | Exists (Block-managed relays, 5 communities per account) — **no published pricing, SLA, or terms anywhere** |

They also ship things young projects never ship: a 1,100-line formal
multi-tenancy spec mechanized in TLA+ and Tamarin, honest known-limitations
tables, and encrypted-to-self read state. Worth respect, and worth stealing
from.

### The four blockers

1. **Identity is Nostr keypairs, full stop.** secp256k1 Schnorr auth
   (NIP-42/98) with no OIDC, no SAML, no SCIM, no JWT bridge anywhere in the
   repo. Integrating means generating and custodying a keypair for every
   Ropeteam member, mapped from our two-stage JWT — a second identity system
   whose key custody becomes our liability, sitting beside an auth design
   whose whole point is that it fails closed with no parallel doors.
2. **OSS multi-tenancy is a spec, not a shipped path.** The formal model
   (host-resolved community, fail-closed — strikingly parallel to our own
   `currentOrgId()`) is merged, but the shipped compose path is one community
   per deployment, and workspace provisioning runs through Block's non-OSS
   Builderlab service. Per-org isolation today means one relay stack per org,
   or DIY provisioning against undocumented internals that move daily.
3. **There is no embed story.** No iframe, no web component, no React SDK; the
   web client is a standalone SPA, the desktop a separate Tauri app. Our
   desktop deliberately ships with `webviewTag` off and `contextIsolation`
   on; embedding a foreign SPA means loosening a security posture we chose,
   and linking out means two apps.
4. **Trust posture conflicts.** Native DMs are relay-side plaintext an
   operator can read (their E2EE path is Nostr-interop gift wraps, not the
   product path). Presence heartbeats have no off-switch for humans. No
   retention policy or export tooling, and **no rate limiting is enforced at
   all** (their own limitations table says so). Our homepage answers "is this
   surveillance?" by name; we cannot bolt on a system whose defaults we would
   spend the trust page apologizing for.

Plus the ops fact: a Rust relay + Redis + MinIO is a second production stack
beside a NestJS API that today has no Sentry, no metrics, and a single
Postgres `documents` table without backups (PENDING.md). We should not double
the surface before the existing one is instrumented.

### What Buzz gets right that we should adopt as ideas

- **Agents as members, not features** — with identity, membership, and audit,
  and access derived from a human owner. Our `adminOpForDevice` and the twin
  already rhyme with this; Phase 2 leans in.
- **Read state is yours** — encrypted to the user's own key, never shown to
  peers. We adopt the policy (self-only read state) even though our storage
  is not E2EE, and we say so plainly rather than implying otherwise.
- **Honest non-goals in the README.** We already do this in CLAUDE.md; the
  chat surface gets the same treatment (below).

## What we already have (inventory)

- API `chat` module: `GET threads`, `GET/POST with/:userId` (`?after` polling
  contract), `read`, convert-message-to-task. `ChatMessage { threadKey,
  fromId, toId, text, readAt?, taskId? }`, `threadKeyFor(a,b)` as storage pk —
  one partition per conversation. Permission: share a team or be admin
  (`assertCanChat`). Doc type `chat_message` in the org-scoped store.
- Web: floating `ManagerHelpWidget`, 8s thread poll, 30s badge poll.
- Desktop: nothing.
- Notifications: `mention` kind and `chat` entity type **declared and never
  wired** — the hooks were left for exactly this.
- Transport: none. No WebSocket/SSE anywhere in the API; everything polls.

## Phase 1 — channels, mentions, transport, desktop

The 20% of Slack that serves the rope: places to talk anchored to the teams
and the work, not a general-purpose communication platform.

### Team channels

- One channel per team, auto-provisioned, membership = team membership
  (resolved through `TeamsService`, the same single door the read scopes use
  — channels must not become a fourth visibility path). Plus one org-wide
  `#general`. Custom channels deferred; a channel that maps to nothing is a
  governance question we don't need yet.
- Storage: same `chat_message` doc type, `threadKey = 'channel:<teamId>'` —
  the pair-key design already makes thread the partition; channels reuse it
  unchanged. A small `chat_channel` doc carries name/topic.
- Threads on messages: `replyTo` field + a thread view; no nested forums.
- `convert-message-to-task` extends to channel messages as-is — this is the
  killer join with the existing task/notification system, keep it prominent.

### Mentions

- `@name` in composer, resolved against visible members (same
  `listTeammateIds` scoping — you cannot mention someone you cannot see).
- Emits the existing-but-unwired `mention` notification kind with a `chat`
  entity link. Bell and (Phase 1.1) desktop tray pick it up.

### Transport — the first push infrastructure

- One SSE endpoint: `GET /api/chat/stream` (`@Sse`), org-scoped, emitting
  message/read/notification events from the in-process `EventEmitter2` that
  already exists for task events. **No Redis, no gateway** — the API runs as
  a single Railway instance, so in-process fan-out is correct; the moment we
  run two instances this needs Redis pub/sub, and the doc that decides
  scaling must say so.
- Web: `EventSource` with the existing 8s poll as automatic fallback (the
  `?after` contract already supports it — nothing breaks if the stream
  drops).
- Desktop: the renderer keeps polling in v1 (30s badge, 8s open thread —
  matching the web's proven pattern through `sync.cjs`). SSE over the
  device-signed door needs a signed handshake that mints a short-lived
  stream token; that's a v1.1 refinement, not a v1 blocker.
- JWT auth on the stream via the existing bearer token; `tv` check on
  connect, and the stream drops on membership change.

### Desktop surface

- New rail destination **Chat** (all roles), following the `NAV_ITEMS` +
  `nav.mode` pattern; thread list + channel view, composer, mentions.
  `check:hooks` / `check:undef` before packaging, as always.
- The web widget stays as-is in Phase 1; Phase 1.1 decides whether web chat
  graduates from floating widget to a sidebar destination.

### Privacy guardrails — structural, stated before code

- **No presence dots, no typing indicators, no last-seen.** Recorded
  non-goals already ban presence signals; chat does not reintroduce them
  sideways. The existing `status: 'active'` (live sitting) remains the only
  liveness anywhere.
- **Read state is self-only.** Unread counts for you; no "seen by" surfaced
  to anyone else, DM or channel. (`readAt` already exists — it powers your
  own badge, nothing more.)
- **Chat content never feeds the work layer.** No message text reaches
  reports, stories, digests, insights, or any model call, except a message
  that explicitly @mentions the twin (Phase 2). Messages are not work data;
  a DM influencing someone's performance story is the product-killing
  failure. Pinned by a spec on the report/digest input assembly.
- **Admins cannot read others' DMs through any surface.** `assertCanChat`
  already refuses; keep the admin bypass for *membership*, never for
  *content*. Operator-level DB access exists (same as every doc in the
  store) — the trust page says "your team's admins can't read your DMs",
  not "nobody can", because the second claim would be false.
- **Retention:** org-configurable, default keep; admin purge rides the
  existing ⌘⇧K purge path. Export deferred until a customer asks.
- Seats unchanged — chat is a capability of a membership, not a new seat
  class.

## Phase 2 — agents in the room

Buzz's thesis, on our rails, without new model spend:

- **The digest posts itself.** Monday's digest (already generated, already
  emailed) posts its one-pager summary to `#general` / team channels, with a
  link to the Overview. Server text, zero model calls, gated by the same
  `ROPETEAM_WEEKLY_DIGEST`-style env until proven.
- **Report/story-ready pings**: when a member's weekly report lands, a
  channel notification (not the content — copy follows the existing
  manager-copy rules: never a machine, a sync, or an HTTP status).
- **@twin in a channel or DM.** The twin answers questions it can already
  answer on a call (`get_member_context` exists; identity resolved
  server-side, never model-supplied — the voice-tools lessons carry over
  verbatim). Text turns ride the same Napster platform as voice.
  **Open question to verify before committing: whether the companion API
  supports text-only turns; if not, this waits.** No member-machine model
  calls for chat — a chat answer must not depend on whose laptop is open.
- Agent messages are visually distinct (agent chip), attributed to the org's
  twin, and rate-limited server-side. Agents never DM first, never read
  channels they weren't invited into, and their turns are logged like tool
  calls.

## Phase 3 — Buzz as an output channel (and the Slack shape)

When a customer already lives in Buzz (or Slack — same shape, different
transport):

- A **Ropeteam bot** with its own keypair joins their community; posts the
  weekly one-pager and digest headline to a channel they pick; deep-links
  back to app.ropeteam.ai. Implemented against `buzz-cli` / the relay's HTTP
  bridge — both JSON, both designed for exactly this.
- Read-only outbound. No ingestion of their chat, no Ropeteam data resident
  in their relay beyond what we post, one signing key per customer org,
  stored server-side like other org integrations (Gmail/Jira precedent).
- Gate on demand: build when a real customer runs Buzz. The Slack variant is
  probably requested first and shares the whole rendering layer.

## Non-goals

- No voice huddles — the Napster check-in is our voice surface; team voice
  is a vendor conversation (PENDING.md already lists the concurrency cap),
  not a relay feature to self-host.
- No E2EE claims. We do not implement E2EE in Phase 1–2 and we do not imply
  it; false crypto promises are worse than honest plaintext-at-operator.
- No embedding of Buzz's SPA, no hosting of their relay, no fork of their
  clients, no Nostr identities for members.
- No general-purpose workspace ambitions: no canvases, no git forge, no
  custom emoji economy. Teams have Slack; Ropeteam's chat exists because the
  conversation about the work belongs next to the picture of the work.

## Open questions

1. Napster text-turn support for the twin (decides Phase 2's @twin scope).
2. Web chat placement: keep the floating widget or promote to a sidebar
   destination once channels exist (leaning: promote — a channel in a bubble
   is cramped).
3. Retention default (keep-forever vs 12 months) — decide with the DPA work
   already pending for Napster.
4. Whether Phase 3's first transport is Buzz or Slack — purely
   demand-driven.
5. Re-evaluate Buzz adoption if two things change: OSS multi-community
   provisioning ships, and an identity bridge (OIDC or delegated signing)
   appears. The blockers are theirs to remove, and the project moves fast.

## Phasing and rough effort

| Phase | Scope | Estimate |
|---|---|---|
| 1 | Channels + mentions + SSE + desktop Chat tab + guardrail specs | 2–3 weeks |
| 1.1 | Desktop stream token, web placement decision, tray pings | ~1 week |
| 2 | Digest/report posts + @twin (pending Napster text-turn check) | 1–2 weeks |
| 3 | Buzz (or Slack) outbound bot | ~1 week, on demand |

The competitive read, for honesty: Buzz is adjacent to us (agents + work
chat), but its center is *communication with agents in it* and ours is *the
measured picture of the work*. Chat serves that picture here. The moment chat
starts competing with the picture for engineering attention, this PRD's
scoping has failed.
