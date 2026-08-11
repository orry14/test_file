# Transcripts — working brief

Start-here file for the transcript build. The full researched plan (adversarially
reviewed, with rationale per decision) is `docs/transcript-plan.html`; this file
is the engineering order of work. Repo layout: `apps/desktop/app` (Electron,
package `ropeteam`), `apps/web/app` (`ropeteam-ui`), `apps/api/app`
(`ropeteam-api`), shared `packages/{contracts,core,ui}`. Every UI surface ships
once from `@ropeteam/ui` to both clients — build the new chat surfaces there.

## The pivot in one line

The promise becomes "your code never leaves your machine": sync the
code-stripped **conversation** (Tier 2), plus repo-relative **file paths**
(Tier 1½) — that unlocks person timelines in DMs, per-project channels, and
digests that stop inventing coordination problems.

## Why (the original bug)

The digest wrote "NAPP work spread across Arun/Danie/Saju, no visible
coordination" — wrong; they worked different parts of one API. Root cause: the
digest prompt *asks* for collisions (`apps/api/app/src/modules/ropeteam/report-llm.client.ts`
~L227-232) but only ever sees project names + item titles; no file/area data
exists server-side. Fix = Tier-1½ evidence + a three-branch prompt (P1), before
any transcript work.

## Ruled decisions (do not re-litigate)

- Filter name: **All · Chat · Work**
- Transcript-expansion audience: same-team + project co-members, org-configurable
- Retention: **keep forever** — hot ~90d in Postgres chunks, cold R2 archive;
  retraction/purge/floor reach both stores
- Per-turn timestamps: **allowed** — wire shape `{uuid, ts, role, text}`
- Tailwind is the styling standard for shared components
- Two org knobs: `org.workDetail` (Tier 1½) and `org.transcriptSync` (Tier 2,
  implies workDetail); real per-org DB config, `shareFullDetail` env flag retires

## Open decisions (get a ruling before P2)

- Code-bearing screenshots: window-class allowlist vs per-member opt-in
- Consent floor: no retroactive transcript upload (proposed, strongly recommended)

## Phases

**P0 — foundations & promise hygiene**
- `project` doc type (canonical name, aliases, umbrella products, rolling
  members) — converge the five "who works on X" computations on it
- Screenshot caption fix: `apps/desktop/app/electron/capture.cjs` ~L359 embeds
  raw prompt + raw command, synced unredacted via `shotToSend` (sync.cjs)
- Retire `shareFullDetail` into org config; delete raw-label branches in
  `safeDescription`/`safeSubtaskSummary` (sync.cjs)
- Fix `getReport` exact-week-bucket lookup (old PENDING.md #1)
- Copy-rewrite PR prepared (~20 surfaces listed in the plan §02) — flips at P2

**P1 — work detail (Tier 1½) + digest grounding** ← the NAPP fix, no consent needed
- Repo-relative paths + per-session file sets (edited vs read) behind
  `org.workDetail`; path scoping rules in plan §02 (own repo root only, org-bound)
- Server: area fingerprints + pairwise overlap (deterministic Jaccard, stoplist
  for lockfiles/generated, edits-required-both-sides, per-pair-window dedupe)
- Digest prompt: AREAS + OVERLAP blocks, coverage lines per member, three-branch
  collision rule (shared→candidate, disjoint→complementary, no-data→silence);
  committed-evidence grounding for "landed" (closure.committed already syncs)
- Gate: replay the NAPP week — complementary workstreams with commit evidence

**P2 — transcripts (Tier 2), dogfooded**
- Client stripper (sync.cjs + new module): fenced/unfenced/inline code out,
  tool i/o + thinking + images never serialized, `[omitted]` over truncation,
  `redact.cjs` pass, sync-delay after session idle
- New payload `session_transcripts` (uuid turns, ~32KB chunk docs
  `transcript:${sessionId}:${n}`, ≤512KB/POST, drained across ticks) +
  `project_key` sidecar column (the migration-001 `manager_id` precedent)
- Per-device member consent gate + consent-timestamp floor; retraction extended
  (chunks, fingerprints, narratives, agent posts by provenance, session threads)
- Read-access logging + member-visible "who viewed"; per-org kill switch;
  server-side second-pass code detector (quarantine)
- Copy flips in the same release; dogfood own org first
- Gate: stripper golden corpus green; firewall spec extended (reports may read
  rope_transcript, never chat_message; thread messages never enter transcripts)

**P3 — person timeline in chat** (build in `packages/ui/src/chat/`)
- Session cards interleaved in DMs: Tier-1 render (title/summary — works for
  everyone), Tier-2 expand; per-day collapse; cards NEVER badge/chime
- All · Chat · Work filter; top strip = member-analytics Recent block, 60s poll,
  DevStatus is the only presence vocabulary on the surface
- Reply-to-card opens the dormant `session:<sessionId>` thread (thread-access.ts
  currently refuses them — door becomes the work-visibility rule); new
  `session_reply` notification kind (the declared-never-emitted `mention` pipe)

**P4 — project channels + sorting**
- Auto-provision per canonical project at ≥2 active members; membership
  auto-adds, never evicts (mute on decay); manual join via work-visibility door
- Two-tier sidebar sort: unread/recent-messages by lastMessageAt above all;
  work-recency (hour-quantized) orders the remainder only
- `work` stream event on the chat socket (card summaries only, never turns)

**P5 — agents**
- Collision heads-up + blocker relay: deterministic, no model, keyless-safe
- Project recap: server-side w/ story key; keyless = announcer-style assembled post
- @ropeteam with context: server-side only when transcripts involved; device
  fallback gets pre-compressed data only; any local claude run seeing teammate
  text runs with explicit tool lockdown flags
- Hard rules pinned by tests: transcripts are untrusted input; agents describe
  work, never evaluate people

**P6 — search + follow-ons**
- `search_tsv` sidecar over transcripts + chat, door-checked endpoint
- Bitbucket commit/PR linkage; umbrella auto-suggestions from cross-repo refs

## Invariants to keep pinned in tests

- `chat-never-feeds-reports` holds both directions (extended as above)
- Tier 2 never leaves the org server for any third party (KB-sync assembly path)
- History floor: use `apps/api/.../history-floor.ts` (`clipSnapshotToFloor`) for
  ANY new snapshot/transcript reader — never read raw repo rows into evidence
- Retraction (`forgetSessionIds`) must reach every new sink you add

## Housekeeping for the next session

- The shared plan URL (https://claude.ai/code/artifact/b8eee77d-ecee-4676-b42f-0ab19efc301a)
  is STALE — it predates the finished consolidation. First session with artifact
  publishing available: republish `docs/transcript-plan.html` to that exact URL
  (pass it as the `url` parameter so the address is kept). The repo file is the
  source of truth.
