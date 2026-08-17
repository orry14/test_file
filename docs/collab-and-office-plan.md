# Docs engine · Workbench collaboration · Context hub · Office — planning brief

Start-here file for the next feature arc. Written 2026-08-17. Four asks from Abhi,
planned against what the codebase already holds. Repo layout: `apps/desktop/app`
(Electron, package `ropeteam`), `apps/web/app` (`ropeteam-ui`), `apps/api/app`
(`ropeteam-api`), shared `packages/{contracts,core,ui}`.

The four asks, verbatim intent:

1. Whenever a member does work, it also outputs documentation / a PRD.
2. Workbench collaboration — a dev can request access to another dev's Claude
   project (which holds far more memory/context), and a split-pane diff lets
   both work together.
3. The same idea grown into a git-repo shape (Gitea was referenced) —
   collaborative AI coding where every member's AI has full project context.
4. Office — a 3D office view of the team (mocks exist; a 3D prototype was made
   outside this repo).

## What already exists that these build on

Three discoveries reshape the plan — these features are mostly extensions of
live machinery, not new systems:

- **Workbench is Claude Code embedded in the app.**
  `apps/desktop/app/src/components/Workbench.tsx` +
  `electron/workbench.cjs` (Agent SDK, real permission prompts via `canUseTool`)
  run the member's own `claude` binary in the real project cwd, so Workbench
  sessions self-report through the normal transcript pipeline.
  `electron/workbench-history.cjs` browses local sessions. Desktop-only; the web
  has no equivalent (it cannot drive a local binary).
- **Transcript sync (Tier 2) is live.** Desktop: `electron/transcript.cjs`
  (text blocks only, redacted at source via `redact.cjs`, 10-min idle window,
  cursor file, private sessions excluded) shipping `session_transcripts` through
  the signed sync envelope. Server: `ROPE_TRANSCRIPT` chunks encrypted app-layer
  AES-256-GCM with per-org HKDF keys from `ROPETEAM_TRANSCRIPT_MASTER_KEY`
  (`transcript-crypto.ts`, fails closed), `secondPassRedact()` re-runs the
  redactor server-side, `searchTokens()` HMAC-hashes the search index. One
  decrypt door: `RopeteamService.getSessionTranscript` — same visibility as the
  session, org knob re-checked, every peer read logged to
  `ROPE_TRANSCRIPT_ACCESS` (visible to the owner). Gates: `org.transcriptSync`,
  per-device `transcriptConsentAt` / `transcriptOptOut`, private sessions
  refused at ingest.
- **Chat project rooms derive themselves.** `thread-access.ts` is the one door;
  a room `channel:project:<orgId>:<projectKey>` appears when the canonical
  project (`ROPE_PROJECT`, maintained by `project-registry.ts` from synced
  sessions) has ≥2 roster members active in a 7-day window. Rooms are derived,
  never provisioned; membership rows are records of touch, not grants.
- **The artifact pattern is well-worn (5 instances).** `ROPE_REPORT`,
  `ROPE_STORY`, `ROPE_DIGEST`, `ROPE_PREP`, `ROPE_ADJUSTMENT` all follow one
  lifecycle: `DOC_TYPE` constant (`storage/doc-types.ts`, append-only strings) +
  contracts interface → repository upsert with derived ids → service owning
  evidence/prompt/cache → device-first generation (device-signed `*-evidence`
  route, member's own CLI runs it — `electron/report-gen.cjs`, `story-gen.cjs` —
  push via `*-push`) → JWT web route + device-signed read twin → server sweep
  fallback when `ROPETEAM_STORY_API_KEY` is set.
- **Git linkage groundwork:** `electron/git-stat.cjs` and `closure.committed`
  already tie sessions to commits. Per-session file sets (Tier 1½,
  `org.workDetail`) and overlap fingerprints are P1 of
  `docs/transcripts-kickoff.md`.
- **No 3D dependency exists in either client.** The Office prototype in the
  screenshots was built outside this repo.

---

## A. Documentation / PRD output from work

**Concept.** Not one doc per session — noise nobody reads. Each project gets a
small set of **living documents** that revise themselves as work lands: a
PRD/spec ("what this is and where it's going"), a decision log (ADR-style),
optionally a changelog and an onboarding "start here". A session ending
*updates* the project's docs. These docs are also the content layer for B and C
— what a new dev (and their Claude) ingests when joining a project.

**Build shape — artifact pattern instance #6.**

- New `ROPE_PROJECT_DOC` doc type, id `doc:${projectKey}:${kind}`, revision
  chain (store revisions, diffable).
- New `electron/doc-gen.cjs` modeled on `report-gen.cjs`; device-signed
  `doc-evidence` / `doc-push` routes; server sweep fallback with the story key.
  Billing stays on whoever benefits — the member's subscription writes their
  project's docs.
- Evidence the server assembles (the model never invents facts): previous
  revision + new session summaries since it + per-session file sets
  (`workDetail`) + commit evidence (`closure.committed`) + transcript excerpts
  via the existing budget-capped `getOwnTranscriptExcerpts`. Project identity,
  dates, citations and every number are the server's; the model writes prose.

**Decisions fixed up front:**

- **Draft vs reviewed.** A report is descriptive; a PRD is a commitment.
  Revisions carry `status: draft | reviewed` + reviewer. Human edits are
  revisions with a human author; the prompt must preserve reviewed sections and
  append rather than rewrite — otherwise the model steamrolls a PM's edit on
  the next session end.
- **Trigger and cadence.** Regenerate on session-idle (reuse the transcript
  pipeline's 10-min debounce) with a per-project cooldown (one auto-revision
  per few hours), plus a manual "Draft/refresh doc" button in Workbench.
  Measure the token ceiling in the same change — the digest/report/story
  lesson: the output budget is part of the format.
- **Redaction.** The generator reads raw local transcripts, so its *output*
  goes through `redact.cjs` before push; `secondPassRedact` applies on ingest.
- **Retraction reaches the new sink.** `forgetSessionIds` must prune doc
  citations and queue a regen. Docs are a new sink; the transcripts-kickoff
  invariant applies.
- **Prompt rules inherited:** no source-file inventories in the PRD (name
  features, not files); the changelog kind may carry paths only behind
  `workDetail`; ownership of work never comes from the model.

**Surfaces:** Docs tab on the Projects page (both clients — parity rule),
pinned in the project chat room with a deterministic "doc updated" post from
`agent:ropeteam` (announcer-style, no model call), Workbench right rail,
markdown export.

## B. Workbench collaboration

The asset the other dev lacks is not the folder — it's the accumulated
context: session history, decisions, project memory. Split the ask:

**B1. Access requests (new, small).** `ROPE_PROJECT_ACCESS` doc: request →
grant per (projectKey, member). Requester finds the project on the Projects
page and requests; active project members get an Inbox/chat notification and
grant. A grant makes the requester a **project co-member**, deliberately
reusing existing doors: the transcript-expansion audience is already "same
team + project co-members" (`thread-access.ts` is the one door), so one grant
simultaneously opens transcript reads, the project chat room, and doc access.
Nothing drifts. Peer transcript reads are already logged and owner-visible —
"who viewed my sessions" comes free and is exactly the trust surface this
feature needs.

**B2. Context import — MCP, not bulk copy.** `~/.claude/projects` history
cannot transplant across machines, and bulk-injecting a teammate's transcripts
into a context window does not scale. Build a **Ropeteam MCP server**: a small
local server in the desktop app, backed by the existing device-signed API,
exposing tools like `project_context(project)`, `teammate_sessions(project)`,
`read_transcript(sessionId)`, `project_doc(project, kind)`, `who_knows(path)`.
Workbench registers it automatically; members can add it to their terminal
Claude config, so the value works outside Workbench too. Context arrives on
demand, through the same read doors, with the same logging. The requester
clones the repo normally (CLAUDE.md travels with the repo); Ropeteam supplies
everything the repo can't hold.

**B3. Split-pane diff.** Three data sources, in order of cost:

1. **File-set overlap (nearly free):** Tier 1½ edited/read file sets give
   "you're both in `src/auth/` today" — surfaced live in Workbench as a
   collision heads-up. Deterministic, no model; the P1 overlap fingerprints
   rendered at the desk instead of in the digest.
2. **Commit evidence:** `closure.committed` + `git-stat.cjs` already link
   sessions to commits — the "their side" pane shows landed diffs against your
   working tree with zero new sync.
3. **Session patches (the new payload):** to show *unpushed* work, the desktop
   captures `git diff` at session idle — redacted, capped, chunked, encrypted
   exactly like transcript chunks, same consent gates and private-session
   exclusion. The 12 Aug "code ships in transcripts" ruling arguably covers
   diffs; confirm rather than assume (open decision 4). With patches synced,
   Workbench renders the true split pane: left = my tree, right = their latest
   session's patch, overlap files flagged.

**Rule that must not bend:** the requester's runs execute on the requester's
machine on the requester's subscription. "Work on his Claude project" must
never mean remote-executing on the owner's machine — that breaks
whoever-benefits-pays and turns one member's subscription into a shared key
through the back door.

Web gets the read side (context viewer, diff viewer, grants UI). Workbench
stays desktop-only.

## C. Git / Gitea — collaborative AI coding

Three layers; the differentiator is owning the context, not hosting git.

**C1. Context Hub (build first — this IS the product).** A server-assembled
per-project canonical context: living docs (A) + transcript index + file-set
fingerprints + decision log + a "who knows what" map ("Sofia: 40 sessions on
the cache layer, last touched Tuesday"). Stored as docs in the single-table
model, served through existing doors, consumed by Workbench and the MCP server
(B2). This makes "everyone's AI has full project context" true regardless of
where the repo is hosted — and it works with GitHub today.

**C2. Git integration (next).** Webhooks/API from existing remotes: commits
and PRs linked to sessions (transcripts-kickoff P6 already sketches Bitbucket
linkage), PR descriptions auto-drafted from session evidence (device-first
generation again), doc revisions cross-referenced to the PRs that motivated
them. Portable idea: the doc engine can maintain a context bundle *inside the
repo itself* (a committed docs/rules file, updated via PR) — then git is the
distribution channel and any AI tool benefits, not only Ropeteam's.

**C3. Ropeteam Git via Gitea (defer, measure demand first).** Gitea is the
right embed candidate (MIT, single Go binary, full API, webhooks, Actions):
one multi-tenant instance, Ropeteam orgs ↔ Gitea orgs, per-member tokens
minted via API, webhooks feeding C1/C2. Costs to be clear-eyed about:
operating a git server (backups, storage growth, auth sync with the two-stage
JWT, seat coupling) and — the big one — holding customers' canonical source
code, a categorically larger trust commitment than redacted transcripts.
Nothing in C1/C2 requires it. Same discipline as the git-remote decision in
`dataReader`: rejected on measurement, adopted only when the cross-machine
case proved real. Instrument the demand before paying for it.

## D. Office — the 3D floor

**v1 needs no new data collection.** Everything in the mocks exists
server-side: the team snapshot (`useTeamSnapshot`, 30s poll — the Climb rides
it at zero request cost), `DevStatus` presence, `safeTitle`/AI summaries,
canonical projects, build shots via presigned R2 URLs (`ShotStrip`), insight
findings with mandatory rationales, team-pooled baselines. The "Token Cost
Incident room forms, 6 people converge" concept is the deterministic insight
layer made spatial; "Why this formed" is the finding's rationale, which the
schema already refuses to store without.

**Three collisions with written non-goals — need explicit product rulings
before build, not silent reversals:**

1. **Hourly timeline scrubber.** "No hourly granularity on a manager view" and
   "no presence signals" are deliberate non-goals; the day spine clamps to
   morning/midday/afternoon because an after-hours label is a presence signal.
   The mock's per-hour dots and "2:28 PM" card stamps are exactly the banned
   surface. Either Edo revises the non-goal explicitly (precedent: the
   team-baseline reversal — put to him twice, reaffirmed, recorded as a
   product decision) or v1 replays at band granularity with "return to live"
   showing current state only.
2. **Screenshot history of the member's screen.** Mock 2 shows the member's
   full VSCode screen. The current promise — About page, homepage, FAQ — is
   that `shot` is only ever the BUILT app's window (`capture.cjs` matches
   window titles to the project; `DENY_RE` refuses Slack/Mail/etc.).
   Screen-at-large capture is a different product with a different consent
   story; the mock's own "Screenshot access permitted" chip concedes it needs
   a new per-member opt-in tier. Recommendation: v1 keeps build-shots and
   makes them a feature — the desk laptop's screen textures the actual build
   shot: charming, informative, inside the existing promise. If screen-at-large
   ever ships, the copy rewrite ships in the same release (stale-promise rule).
3. **Metrics beside every name at once.** Token counts, words typed and prompt
   counts on every desk simultaneously is a comparison surface — the
   defeated-by-arithmetic leaderboard the Climb avoided by sizing climbers
   only by shipped impact and killing the per-person "Spend today" hover.
   Recommendation: desk cards carry title + AI summary + project + status dot
   (all already manager-visible per session); numbers live one click deep on
   the member page where they already exist with team-labelled baselines.
   Cost never appears on the floor at all.

**Trust-compatible v1 design:**

- Zones = teams (or dominant shared project when the org has ≤1 real team —
  the Climb's rope-grouping precedent), desks = members, status via
  `DevStatus` (the one presence vocabulary; `active` requires a live sitting —
  `devshape.js` mirrors this client-side, both must move together).
  `hideFromPeers` and private sessions apply exactly as on the Climb: private
  sessions never place anyone.
- Visibility: not manager-only — members see their `listTeammateIds` scope,
  managers their subtree, same three doors as everything else. Role changes
  *detail* (metric tabs manager-only), not presence on the floor.
- Topology events (v2): rooms form from P1 overlap fingerprints + insight
  findings; the rail explains with the stored rationale. "Guided walk" = a
  camera tour ordered by the Climb's existing "Needs you now" ranking.
- Replay (v2, post-ruling): requires persisting periodic floor frames (a new
  bucketed doc type) — history floor, retraction and retention must reach it.
  Do not build the storage before ruling 1 resolves.

**Tech.** Three options: (a) 2.5D isometric SVG/Canvas like the Climb —
cheapest, themable, weakest wow; (b) **react-three-fiber + drei, low-poly
stylized office** — real camera and walk, avatar photo billboards, instanced
desks, shot-textured laptop screens; lazy-load the route so ~150KB+ of
three.js never touches initial load; (c) pre-rendered scene + DOM overlay
(the mock-1 look) — fast to fake, but rooms cannot reorganize, which kills the
topology feature. Recommend (b), built once in `packages/ui` for both clients.
A 3D prototype exists outside this repo — pull it in as the starting point.
Positioning vs the Climb, stated on both screens: Office = "where work happens
right now" (ambient awareness); Climb = "how the week is going" (narrative).

## Cross-cutting invariants (every feature above)

- Every new sink honors retraction (`forgetSessionIds`), the history floor
  (`clipSnapshotToFloor` for any new reader), private sessions, and
  fail-closed org scoping via `PostgresBaseRepository`.
- Every web route gets its device-signed twin; actor identity always from the
  envelope/JWT, never model-supplied.
- Every new prompt gets its token ceiling measured in the same change, with
  `stop_reason` checked.
- Every promise-touching change (screenshots, code sync, access grants) ships
  its copy rewrite in the same release — About page, homepage trust section,
  FAQ.
- Generation always runs on the machine of whoever benefits, with the
  story-key server fallback. No shared Anthropic key, ever.

## Sequencing and rough effort

| Phase | What | Size | Depends on |
|---|---|---|---|
| 1a | Doc engine (A): `ROPE_PROJECT_DOC`, `doc-gen.cjs`, Projects Docs tab, room announcements | ~1–2 wks | Nothing — pattern #6 |
| 1b | Office v1 (D): r3f floor over team snapshot, build-shot laptops, band-level time | ~2–3 wks | Rulings 1–3; asset work dominates |
| 2 | Project access (B1) + MCP server (B2) + Context Hub v1 (C1) | ~2–3 wks | Transcript sync (live), A for docs |
| 3 | Session patches + split-pane Workbench view (B3); Office topology/replay (D v2) | ~2–3 wks | Patch ruling; P1 fingerprints |
| 4 | Git integration (C2); then measure demand for Gitea (C3) | ~2 wks; C3 is a quarter | Phases 2–3 |

1a and 1b are independent and can run in parallel. Phase 2 is where
"collaborative AI coding" becomes demoable end to end: request access → grant
→ clone → Workbench with the team's full context via MCP.

## Open decisions (get rulings before the affected builds)

1. Office timeline granularity — revise the "no hourly granularity / no
   presence signals" non-goal explicitly, or clamp replay to bands?
2. Screen-at-large screenshot history — in scope at all? If yes: per-member
   opt-in tier, copy rewrite in the same release.
3. Metrics on the floor — any numbers beside names on the all-team view, or
   detail stays one click deep?
4. Do session diffs fall under the "code ships in transcripts" ruling (same
   door, same consent), or need their own knob?
5. Who grants project access — any active project member, or manager/admin
   only? Confirm a grant widens the transcript-expansion audience.
6. PRD review workflow — who marks a revision `reviewed`; does an unreviewed
   AI draft ever show on a client-facing surface?
7. Is hosting git (C3) on the roadmap at all this year, or is C1+C2 the bet?
