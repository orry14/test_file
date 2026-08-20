# Ropeteam Collab — Implementation Plan

**Baseline:** [COLLAB-AUDIT.md](COLLAB-AUDIT.md) (19 Aug 2026, verdict PARTIALLY / 85%)
**Goal:** Person B joins an existing project, uses their own Claude on their own machine, and
receives Person A's accumulated context automatically — permission-controlled, trustworthy, and
without A re-explaining anything.

**Not in scope:** 3D Office. No source-code upload. No rewrite of working architecture.

---

## 0. Corrections to the audit baseline

Inspection turned up three places where the audit was wrong or incomplete. The plan is built on
the corrected picture.

| Audit said | Actually |
|---|---|
| "Human review of generated docs — **not implemented**" | **It is implemented.** `ProjectDoc.status: 'draft' \| 'reviewed'`, `reviewedBy`, `reviewedAt`; `DocService.setReviewed()` ([doc.service.ts:394-415](apps/api/app/src/modules/ropeteam/doc.service.ts#L394-L415)); JWT route `project-doc-review` + device twin `doc-review`; UI chip and toggle in `packages/ui/src/chat/docs.tsx:186-215`. Every regeneration resets to draft. MCP already prints *"Draft: AI-written, not human-reviewed."* **Requirement 6's review sub-item needs surfacing and gating, not building.** |
| "`who_knows_path` lacks the untrusted-data banner" | True, **and three more unbannered paths exist**: `project_decisions` empty-result branch ([mcp-context.cjs:287-296](apps/desktop/app/electron/mcp-context.cjs#L287-L296)), `project_context` empty-body branch (banner but no delimiters, `:269-278`), and all error/catch strings (`:321-348`, `:408`, `:437`, `:495`). |
| Revoke risk "passed live only because the org has zero teams" | Confirmed and **worse than stated**: `collab-revoke.spec.ts` constructs `new TeamsService(new TeamsRepository(), …)` but **never creates a team row**, so axis 3 is vacuous in the entire existing test suite too. The gap is untested in CI, not just in dogfood. |

One more finding that changes requirement 3's design: **no git author data exists anywhere.**
`git-stat.cjs:151` pins `--pretty=format:%H %cI` with the comment *"Deliberately NOT %s (subject)"*,
and a repo-wide grep for `shortlog|--author|blame|%an|%ae` returns zero hits. `who_knows_path` is
built entirely on `SessionSummary.files.edited` ([path-knowledge.ts:66](apps/api/app/src/modules/ropeteam/path-knowledge.ts#L66)).
Git contributor knowledge is **new data**, not a new query over existing data.

---

## 1. Policy decisions (confirmed with the product owner)

These three resolve genuine conflicts in the requirements. Everything below depends on them.

| # | Decision | Consequence |
|---|---|---|
| **D1** | **Projects carry a `discoverable` flag, default OFF.** Undiscoverable projects are invisible to non-members. Discoverable ones expose name + key + owner only. | Resolves the R1↔R2 deadlock: you cannot request access to something you cannot see, but least-privilege stays the default. |
| **D2** | **Revoke is an explicit deny.** A withdrawn grant beats the roster axis *and* the org-chart axis for that project's docs. | Requirement 5 satisfied without weakening legitimate org visibility, which stays a separate channel. |
| **D3** | **Git ingest = per-file contributor counts, members only.** Device maps git authors → org members locally by email; uploads `memberId + commitCount + lastAt`. Unmapped authors become an anonymous tally. No names, emails, subjects, or content leave the machine. | Requirements 3 and 10 satisfied without introducing PII or breaking *"Ropeteam stores commit metadata only."* |

---

## 2. Workstreams

Ordered so that security lands first and cheapest, and the largest new data flow lands after the
guardrails protecting it exist.

### Phase 1 — Security hardening (no new data, no new surface)

**W1 · Revoke is an explicit deny** — *Requirement 5*
`assertReadable()` ([doc.service.ts:481-524](apps/api/app/src/modules/ropeteam/doc.service.ts#L481-L524)) gains a
axis-0 short-circuit before every other axis:

```ts
const grant = await this.projectAccess.grantStatus(project.key, actorId);
if (grantWithdrawn(grant)) throw new ForbiddenException(
  'Your access to this project was revoked.');   // beats roster AND org chart
```

`grantWithdrawn()` already exists in [project-standing.ts](apps/api/app/src/modules/ropeteam/project-standing.ts);
`ProjectAccessStatus` already includes `'revoked' | 'declined'`. This is a ~4-line change plus a
documentation block recording D2 as the intended semantics. Apply the same guard to
`project-file-context.service.ts:69` and `path-knowledge` reads so all three MCP tools agree.

*Tests* — extend `collab-revoke.spec.ts` with a new describe block that **actually creates team
rows** via `TeamsRepository.create()`: revoked collaborator + roster member on the same team →
must be denied for docs, decisions, and path knowledge. Add the mirror case (never-granted
teammate → still allowed) so org visibility is proven intact rather than collaterally broken.

**W2 · MCP untrusted-data framing everywhere** — *Requirement 11*
Introduce one wrapper in `mcp-context.cjs` — `wrapUntrusted(body, BEGIN, END)` — and route
`renderPathKnowledge` plus the three currently-bare branches through it. Today the notice is
spliced by hand at three call sites, which is why coverage drifted.

*Tests* — `mcp-signals.test.cjs:359` currently loops only `['project_context','project_decisions']`.
Change it to loop **every** tool and every branch (populated, empty, unavailable, error). Add
cross-project authorization cases to `injection-corpus.test.cjs`: a `projectKey`/`path` argument
carrying delimiter text, reminder tags, or another project's key must never widen access or break
framing.

**W3 · Identity can never come from the model** — *Requirements 11, 12*
Already true by construction (tool schemas expose only `projectKey`/`path`/`query`/`limit`/`offset`;
identity comes from the device envelope). Convert that from a property into a **pinned invariant**:
a test asserting no tool schema ever gains a `memberId`/`orgId`/`token`/`email` key, alongside the
existing `mcp-signals.test.cjs:426` tool-list pin.

**W4 · Own-machine / own-subscription proof** — *Requirement 9*
Structural tests, plus honest documentation of the limit:
- No API route matches execute-shaped patterns (`/execute`, `/run`, `/query`, `/prompt`, `/completion`).
- `sync.cjs`, `mcp-context.cjs`, `context-client.cjs`, `mcp-stdio.cjs` never read `ANTHROPIC_API_KEY`
  or `settings.anthropicKey`, and never send it.
- Every MCP tool handler returns text and performs no `child_process` spawn.

*Documented limitation:* tests prove Ropeteam **has no mechanism** to execute Claude remotely or
share credentials. They cannot prove two humans used two different Anthropic subscriptions — that
needs two machines and two accounts. This goes in the final report as UNTESTED, not PASS.

### Phase 2 — Discovery and access requests

**W5 · Project discovery** — *Requirement 1*
- Contract: `RopeProject.discoverable?: boolean` (default false).
- Service: `listProjectsFor(actorId, role)` returns two disjoint sets — `mine` (full read access,
  via the same `assertReadable` rule so there is one authority) and `discoverable` (name, key,
  owner display name, member count — **nothing else**).
- Routes: `GET /projects-visible` (JWT) + `POST /projects-visible-device` (DeviceSignatureGuard),
  following the existing paired-twin pattern used by `overlaps` / `overlaps-device`.
- MCP: a fourth tool `project_list` registered in `tools()` ([mcp-context.cjs:384](apps/desktop/app/electron/mcp-context.cjs#L384)).
  Because `serverSpec()` is the single source of truth for both transports, the Workbench
  in-process server and the stdio bridge pick it up with no further wiring.
- Instructions string updated so Claude calls `project_list` first instead of guessing a key.

*Tests* — a member sees only their own + discoverable projects; an undiscoverable project owned by
a stranger never appears; the tool returns no context/decisions/file data for a discoverable-but-
ungranted project; cross-org projects never appear.

**W6 · Access request flow** — *Requirement 2*
Add `'requested'` to `ProjectAccessStatus` (union already has `pending | active | revoked | declined`;
`pending` means *invited, awaiting invitee* and must not be overloaded).

| Action | Route | Who |
|---|---|---|
| Request access | `project-access/request` + device twin | any member, discoverable projects only |
| Approve / reject | `project-access/decide` + device twin | project members with write standing, or org staff |
| Invite / respond / revoke | *unchanged* | as today |

A `requested` row grants nothing until approved — it flows through the same
`ProjectAccess` document and the same `grantStatus()` chokepoint, so `assertReadable` needs no new
axis. Notify the approver using the existing `notification` doc type.

*Tests* — request on an undiscoverable project → 403; approval by a non-member → 403; approved
request → access granted; rejected request → no access and a re-request is possible; a `requested`
row never satisfies `grantStatus === 'active'`.

### Phase 3 — Context quality and anti-hallucination

**W7 · Evidence-graded PRD sections** — *Requirements 6, 7*
Root cause of both the tautology and the false *"session patches implemented and verified"* claim:
`collectEvidence()` emits only model-written session titles/summaries, and the prompt orders the
model to `fill exactly these keys` while only two of six sections carry a "leave empty" escape.

Three changes, all server-side so validation stays server-owned:
1. **Grading.** Extend `PrdSection` with `confidence: 'observed' | 'inferred' | 'unknown'`.
   `observed` requires cited evidence; sections with none must be `unknown` and may say so plainly.
2. **Prompt.** Give every section the same explicit "leave empty rather than pad" permission that
   `out_of_scope` and `open_questions` already have, and forbid implementation-status claims unless
   the evidence contains a commit or a `committed: yes` session.
3. **Validator.** New `assertNoUnsupportedStatusClaims(sections, evidence)` hooked at
   [doc.service.ts:273-280](apps/api/app/src/modules/ropeteam/doc.service.ts#L273-L280) — the one place holding mapped
   bodies, `knownIds`, and `current` together. Phrases like *implemented*, *verified*, *shipped*,
   *complete*, *working* in a section graded `observed` with no citation → 422, same rejection
   mechanism `looksLikeRefusal` already uses.

**W8 · One date, not three** — *Requirement 6*
The audit's three-dates-in-one-payload bug is three independent renderers:
[mcp-context.cjs:226](apps/desktop/app/electron/mcp-context.cjs#L226) (spec updated),
[freshness.cjs:85](apps/desktop/app/electron/freshness.cjs#L85) (record last updated), and
`mcp-context.cjs:127` (per-entry date). Compute one `recordUpdatedAt` in `shapeContext()` and have
all renderers read it.

*Tests* — a regression spec fixture reproducing the exact audit failure: evidence with no commits
must not yield a section claiming a feature is implemented; a doc whose dates disagree must render
one date.

### Phase 4 — Knowledge depth

**W9 · Git contributor ingest** — *Requirements 3, 10*
New device function `gitPathContributors(dir, {paths, run})` in `git-stat.cjs` — the only module
permitted to shell out to git. Uses `git log --pretty=format:%H|%ae|%cI --name-only` over a bounded
window, then **maps author emails to org member ids locally** and discards the emails before
anything is queued for sync.

Guardrails matching existing conventions in that file:
- reuse `shapeStoplisted()`; cap files per project and contributors per file;
- reuse `GIT_TIMEOUT_MS` / `MAX_OUTPUT_BYTES`; per-tick project budget like `MAX_SHAPE_PROJECTS_PER_TICK`;
- gated on the existing `workDetail` org knob — no new consent surface;
- **never** `%s`, `%an`, patch text, or absolute paths.

Wire shape (new contract `PathContributors`):
```ts
{ path: string;
  contributors: { memberId: string; commits: number; lastAt: string }[];
  unmappedAuthors: number;      // count only
  totalCommits: number }
```

`path-knowledge.service.ts` merges the two sources and labels them distinctly, satisfying
requirement 3's "distinguish historical contributors from currently active collaborators":

```
Who has edited "apps/api/.../doc.service.ts" in ropeteam-monorepo:

ACTIVE IN ROPETEAM SESSIONS
  1. Aashish — 4 session(s), last 2026-08-18

HISTORICAL CONTRIBUTORS (from git history)
  2. Priya — 34 commit(s), last 2026-08-11
  + 2 contributors not matched to a Ropeteam member

No reliable contributor could be established for this path.   ← when both are empty
```

**W10 · Reservoir bootstrap** — *Requirement 10*
Feed the same contributor/commit digest into `collectEvidence()` as a compact, capped
**project-shape block** (top directories, contributor counts, commit cadence, first/last commit
dates) — never a commit dump. This gives the PRD generator something to ground `current_state` in
besides its own prior prose, which is the structural cause of W7's tautology.

### Phase 5 — Attribution and UX

**W11 · Unambiguous overlap attribution** — *Requirement 4*
`live-overlap.service.ts:114` already filters `f.memberId !== actorId`, so your own other device
**cannot currently appear at all** — all of a member's devices collapse into one snapshot keyed by
memberId ([contracts:294](packages/contracts/src/index.ts#L294) *"pk = memberId, id = memberId"*).
So the fix is not device plumbing; it is making the existing relationship explicit rather than
leaving Claude to infer it from a display name:

```
Live overlap — another member of your organization is editing the same file:
  Aashish (another member, active 6 min ago): apps/.../git-stat.cjs (+348 -1 uncommitted)
```

Add an explicit `relation: 'other-member' | 'self-other-session' | 'unknown'` to `LiveOverlap`, set
server-side from memberId comparison, and render it. `unknown` covers the case where the peer is not
nameable under `nameableFilter`. Multiple devices of one member remain *by design* a single
identity — which the tests will pin rather than pretend otherwise.

*Tests* — two distinct members overlapping → `other-member`; one member with two devices writing the
same snapshot → **no** overlap emitted (pinning the collapse as intended behaviour, per requirement
4's "multiple devices belonging to the same user"); unnameable peer → `unknown`, never a leaked id.

**W12 · Automatic MCP registration** — *Requirement 8*
Today `--setup` **only prints a string** ([mcp-stdio.cjs:132-146](apps/desktop/app/electron/mcp-stdio.cjs#L132-L146))
— it writes nothing and spawns nothing. There is no automatic registration anywhere.

Implement the safest supported mechanism: after successful enrollment
([main.cjs:1354-1375](apps/desktop/app/electron/main.cjs#L1354-L1375)), resolve the bundled script path and
spawn the user's own `claude` binary — already located by `claude-cli.cjs` —

```
claude mcp add ropeteam --scope user -- node <bundled>/mcp-stdio.cjs
```

behind an explicit one-time consent prompt in `Onboarding.tsx`, idempotent (skip when
`claude mcp list` already contains `ropeteam`), and failing soft to today's printed instructions.
`--scope user` is what makes it work in every directory the employee later opens.

*Documented limitations:* Claude Code must already be installed and on PATH; a user-scope entry is
global to that machine account; Ropeteam never reads or writes Claude credentials — the only
existing `~/.claude.json` access stays the read-only display-name lookup at `store.cjs:159-169`.

---

## 3. Privacy regression guard — *Requirement 12*

The audit rated privacy the strongest area, so it gets an explicit non-regression harness rather
than trust. One spec asserting that across **every** payload a collaborator can obtain and every
stored document:

no `@@ -` / `diff --git` · no absolute paths · no `PRIVATE KEY` / `sk-ant` / `.pem` / `.env` ·
no bearer tokens or `ed25519=` · no transcripts unless `transcriptSync` · no third-party emails ·
no commit subjects · identity never model-supplied

This runs against the new git-ingest path too, which is the only workstream that adds outbound data.

---

## 4. Verification

| Gate | Command |
|---|---|
| API tests | `pnpm --filter ropeteam-api test` |
| API typecheck / lint | `pnpm --filter ropeteam-api typecheck` · `lint` |
| Desktop MCP + collab tests | `node --test electron/{mcp-signals,mcp-stdio,context-client,injection-corpus,freshness,doc-gen}.test.cjs` |
| Build | `pnpm build` |

**Live acceptance** against the running dogfood stack (API :3000, Postgres :5433), re-running the
exact audit scenarios: Person B asks a natural question → Claude calls `project_list` and resolves
the right project **without guessing**; requests access to a discoverable project; A approves;
`who_knows_path` on `device-signature.guard.ts` now names historical contributors; revoke with a
real team row in place → all three tools deny.

---

## 5. Conflicts and ambiguities

Resolved by D1–D3 above. Three remain, and I will proceed on the stated assumption unless corrected:

1. **Requirement 6 asks to "add a human-review state/workflow" that already exists.** I will not
   rebuild it. I will gate on it instead — MCP output already flags drafts; W7 adds per-section
   confidence so a reviewer knows *what* to check. If you intended a full approval **queue** with
   reviewer assignment, say so — that is a separate UI workstream.
2. **Requirement 4 asks to distinguish "the current user's other device/session."** As built this
   cannot occur: devices collapse into one member snapshot and self-overlaps are filtered out. I
   will pin that as intended behaviour and add the `relation` field for genuine ambiguity, rather
   than adding a device dimension to snapshots — that would be a schema change to the core sync
   model for a case that does not arise.
3. **Requirement 8's "no manual command" cannot be absolute.** If Claude Code is not installed, or
   not on PATH, registration must fall back to instructions. I will make the happy path fully
   automatic and document the fallback rather than claim it is unconditional.

---

## 6. Sequencing

Phase 1 → 2 → 3 → 4 → 5, with tests written alongside each workstream and the full suite run at
every phase boundary. Phases 1 and 2 alone move the boss demo from "Claude guesses the project key"
to "Claude discovers the right project and revoke provably works" — the two findings that most
weakened the audit verdict.
