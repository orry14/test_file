# Ropeteam Collab — PRD and implementation plan

One document, two halves: the product definition (Part I) and the engineering plan
(Part II). Combined at the product owner's request rather than split across
`collab-prd.md` and `collab-implementation-plan.md`.

- **Date:** 18 Aug 2026
- **Status:** Steps 1–6 implemented and verified; Steps 7+ planned
- **Sources:** `docs/collab-and-office-plan.md` (the original brief), `docs/collab-investigation.md`,
  `docs/collab-mcp-probe.md`, and the state of the repository as inspected today
- **Scope of this document:** documentation only. No application code, migrations,
  MCP tools, or refactoring accompany it.

Every claim below was checked against the codebase. Where the original plan (the
PDF) proposed something we have not built, it is marked **PLANNED**, not described
as if it exists.

### Tag key

| Tag | Meaning |
|---|---|
| **[SUPPORTED BY PDF]** | Proposed in the original `collab-and-office-plan` brief |
| **[IMPLEMENTED]** | Built, tested, and verified in Steps 1–6 |
| **[PLANNED]** | Agreed direction, not built |
| **[OPEN PRODUCT DECISION]** | Requires a ruling before it can be built — deliberately unresolved here |

---
---

# PART I — PRD

## 1. Problem statement

Git shares the code. It does not share the reasoning around the code.

When Developer A has spent months on a project, their accumulated understanding —
which approaches were tried and rejected, why authentication is shaped the way it
is, which files matter, what the constraints are — lives in two places: A's head,
and A's Claude Code session history on A's laptop (`~/.claude/projects`).

When Developer B clones the same repository, B's Claude starts from zero. It can
read the code but not the decisions behind it. B either re-derives context
expensively, interrupts A repeatedly, or — worst — relitigates a question the team
already settled.

Session history cannot simply be copied across machines, and bulk-injecting a
teammate's transcripts into a context window does not scale.

## 2. Product goal

> A developer can work on another developer's project using their own Claude Code,
> while Claude can access the project's accumulated engineering context.

Three constraints are load-bearing, all from the original brief:

- **Whoever benefits runs the AI.** B's Claude runs on B's machine.
- **Whoever benefits pays.** B's own subscription. No shared Anthropic key, ever.
- **No remote execution.** "Work on his Claude project" must never mean executing
  on A's machine. **[IMPLEMENTED]** — `claude-cli.cjs childEnv()` strips
  `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and every
  provider-routing variable from every run.

## 3. User personas

| Persona | Wants | Constraint they care about |
|---|---|---|
| **Project owner (A)** | To onboard someone without a week of hand-holding | Not to leak their private work, other projects, or their conversations |
| **Joining developer (B)** | Their own Claude to know why the code is the way it is | To use their own tools, subscription and machine |
| **Org admin** | Control over whether Collab is on at all | An auditable, revocable, org-level switch |
| **Manager** | Unaffected | That Collab does not quietly widen who can see whom |

The fourth row is a real requirement, not a courtesy: the investigation established
that widening `listTeammateIds` would silently change the Climb, digests, member
analytics, DM eligibility and the people directory. Collab must not touch it.

## 4. Core user journeys

### 4.1 Owner invites a developer **[IMPLEMENTED]**

A opens **Projects → People** on a project they work on, picks a teammate, and
sends an invitation with an optional note. Only people who work on the project (or
org staff) can invite. A collaborator cannot invite further collaborators —
reading is not authority to widen.

### 4.2 Developer accepts **[IMPLEMENTED]**

B sees a pending invitation on the Projects page and accepts or declines.
**A pending invitation grants nothing** — access begins only at acceptance. B can
also decline, and can later revoke their own access (leaving is not a privilege).

### 4.3 Developer uses their own Claude Code **[IMPLEMENTED]**

B clones the repository normally — `CLAUDE.md` travels with the repo. B opens
Workbench (Claude Code embedded in the Ropeteam desktop app), which registers a
local, in-process MCP server exposing Ropeteam's context tools.

### 4.4 Claude accesses authorized project context **[IMPLEMENTED]**

Measured, in a real session:

```
B: "I just joined project-x. What should I know before I start working on it?"

  → mcp__ropeteam__project_context   {"projectKey":"project-x"}      1333 bytes
  → mcp__ropeteam__project_decisions {"projectKey":"project-x"}      1312 bytes

B's Claude answers with the project's purpose, current shape, scope boundaries and
five recorded decisions — and volunteers that the documents are AI-written drafts
that have not been human-reviewed.
```

A denied project returns an authorization error, and Claude reports *"the call was
denied, not empty"* without probing further.

## 5. What Collab IS

- A **project-scoped grant** letting one member read one project's living documents.
- A **local MCP server** that hands the member's own Claude that context on demand.
- A **read** feature. No Collab path writes anything to a project.
- **Additive to existing authorization.** It opens one door that was already
  closed, for one project, for one person, revocable at any time.

## 6. What Collab is NOT

- **Not remote execution.** B never runs anything on A's machine.
- **Not a shared subscription.** Each developer's Claude bills their own account.
- **Not general team visibility.** A grant does not make B a teammate; B cannot DM
  A, see A on the org tree, or appear in A's manager-facing surfaces.
- **Not transcript access.** No Collab surface exposes conversations today.
- **Not a git host.** Gitea is explicitly deferred, per the PDF's own C3 reasoning.
- **Not a new storage system.** Collab reads the existing `ROPE_PROJECT_DOC`
  documents through the existing device-signed route.

## 7. Project-scoped permission model **[IMPLEMENTED]**

### The document

`DOC_TYPE.ROPE_PROJECT_ACCESS` (`'rope_project_access'`), tenant-scoped, one row per
`(projectKey, memberId)`, id `projaccess:${projectKey}:${memberId}`.

```ts
interface ProjectAccess {
  id, projectKey, projectName?, memberId
  status: 'pending' | 'active' | 'revoked' | 'declined'
  scopes: ProjectAccessScope[]        // today: ['docs'] and nothing else
  invitedBy, invitedAt, respondedAt?, revokedBy?, revokedAt?, note?
  createdAt, updatedAt
}
```

**Why a separate document, not `RopeProject.members`:** the project roster is
*derived*. `ProjectRegistry.setMemberActivity()` recomputes it from synced sessions
on every sync and splices out anyone with no current activity. A grant written
there would vanish on the grantee's next sync. The roster records *touch*; this
document records *permission*. A test pins that a grant never appears on the roster.

### The authorization rule

The read door gained exactly **one** new branch, in `DocService.assertReadable`:

```
allowed(actor, project) =
     callerIsOrgStaff(actorRole)                              // existing
  || project.members.has(actor)                               // existing
  || ∃ r ∈ project.members : listTeammateIds(actor).has(r)     // existing
  || projectAccess.hasActiveGrant(project.key, actor)          // NEW
```

`hasActiveGrant` is fail-closed: anything other than an explicitly `active` grant
returns false. `listTeammateIds` is untouched — asserted by test.

### Who may do what

| Actor | Invite | Accept | Revoke others | Revoke self | Read docs |
|---|---|---|---|---|---|
| Org staff | ✅ | — | ✅ | — | ✅ |
| Project member | ✅ | — | ✅ | — | ✅ |
| Active collaborator | ❌ | — | ❌ | ✅ | ✅ |
| Pending invitee | ❌ | ✅ | ❌ | — | ❌ |
| Revoked / declined | ❌ | ❌ | ❌ | — | ❌ |
| Unrelated member | ❌ | ❌ | ❌ | — | ❌ |

**Who may grant** was open decision 5 in the investigation and is now resolved as
*project members or org staff*. Manager-only would have made the peer-to-peer case
— the whole point — impossible.

### Revocation

Every door calls `hasActiveGrant()` per request and **nothing caches the verdict**,
so revocation lands on the next call. Verified live: revoke, then both MCP tools
returned `forbidden` immediately.

#### The derived roster is not permission (Phase G.1)

Production validation found the table above was aspirational for one row. A
collaborator who **did work** on the project entered `RopeProject.members` via
`ProjectRegistry.setMemberActivity()` — and every door read that roster as
permission. Revoking their grant therefore did not remove their access; it also
left them able to write project docs and to **administer the project's access
list**, i.e. invite others and revoke the people who might notice.

The roster records TOUCH, not permission, and there were two ways it leaked:

1. `roster.has(actorId)` — the direct read.
2. `listTeammateIds()` seeds its set with the caller themselves, so
   "do I share a team with anyone on this roster?" matched the revoked
   collaborator against **their own** roster entry.

**The ruling.** `invite()` refuses anyone already on the roster, so a grant row
can only exist for someone who was not a member when it was written. If they are
on the roster now, that entry is a *consequence* of the grant and cannot be
independent evidence for it. Therefore: **once a grant row exists it is the
authority for that person's project access, and `active` is the only status that
opens anything.** Three axes stay distinct:

| Axis | Test | Effect of revoke |
|---|---|---|
| Native project membership | on the roster, **no grant row** | none — untouched |
| Collab-granted access | grant row is `active` | access ends next request |
| Revoked Collab access | grant row exists, not `active` | denied at every door |
| Org chart | shares a team with someone **else** on the roster | none — they would have it with no grant at all |

Deliberately NOT done: deleting the roster entry. The work happened, the digest
still counts it, and re-granting restores access with no repair step. `invite()`
was corrected to allow re-inviting a previously-revoked contributor — without
that, this fix would have made revocation permanent and unappealable.

#### The project chat room is not part of the grant (Phase G.2)

The same derived roster had a second consumer: `ChatRepository.findChannelProject()`
reads the very same ROPE_PROJECT document, and the project-channel door treated a
roster entry as permission. So a grant scoped to `docs` also opened the team's
room — free-form discussion, verbatim blocker text from check-ins, and collision
heads-ups. Three things compounded it:

* one read called `markThreadRead` → `upsertMembership`, and the door's membership
  clause then admitted them **forever**, outliving both the roster and the revoke;
* `listTeammateIds` seeds its set with the caller, so a collaborator satisfied
  "do I share a team with anyone on this roster?" against their **own** entry;
* and it cut the other way — a collaborator in `mayName()`'s audience is nobody's
  teammate, which made `visibleToAll` false for every native member and silently
  suppressed that project's collision and blocker posts for the **native team**,
  for a rolling week, renewed by each contribution. Measured: the heads-up count
  went to 0.

**The ruling.** The chat door asks for `isNativeProjectMember()` — on the roster,
no grant row. The rule itself lives in `project-standing.ts` as a pure function,
because RopeteamModule already imports ChatModule and a DI edge back would be a
cycle; chat reads the grant through its own repository exactly as it has always
read the project.

| Actor | Project docs | Project chat room |
|---|---|---|
| Org staff | ✅ | ✅ |
| Native project member | ✅ | ✅ |
| Active collaborator | ✅ | ❌ |
| Pending / revoked / declined | ❌ | ❌ |
| Teammate of a project member | ✅ | ✅ — org chart, not the grant |

**No new scope.** `ProjectAccessScope` remains exactly `'docs'`, asserted by test.
A `chat` scope was considered and rejected for now: putting an outsider in a
team's room changes what natives feel able to say, so it needs consent design,
not a flag.

**Known gap this leaves:** an active collaborator has no room in which to discuss
the project they can read. They are not teammates, so DMs are unavailable to them
either. That is a real product gap, accepted deliberately rather than closed by
widening the grant.

**Data:** no migration. Membership rows written before the fix no longer grant
anything, and are left in place because they also carry read cursors —
`tools/audit-collab-chat-rows.mjs` reports what exists.

#### Known bound: revocation is not instant on an OPEN chat stream

`ChatStreamRegistry` caches each door verdict for `DOOR_CACHE_MS = 5_000` so a
busy room does not re-run the access check per delivered frame. A member whose
access ends while they hold an open stream can therefore receive up to five more
seconds of frames from that room.

This is **pre-existing and applies to every revocation path in chat**, not to
Collab specifically — and it is bounded, small, and on a surface a Collab
collaborator can no longer reach at all after G.2. Deliberately left alone:
tightening it would re-run the door on every frame of every room for every
member, which is a real cost paid continuously to close a five-second window.

It would need changing only if a security requirement demanded *immediate*
revocation of in-flight delivery. No such requirement exists today; if one
arrives, the fix is to invalidate the cached verdict on the access-changed event
rather than to shorten the TTL.

### Monitoring (beta)

Two halves, both on surfaces that already existed:

* **Pull** — `GET /health/collab` (terminus, outside `/api`, deliberately NOT part
  of readiness) reports per-route counts, denials, failures, p50/p95/p99, the
  breached thresholds, and the thresholds themselves so a scraper cannot drift.
* **Push** — `CollabAlertsService` evaluates the same `collabAlerts()` on a timer
  and writes breaches to the process log at ERROR. Edge-triggered: logged when a
  breach starts, repeated every 15 minutes while it persists, and once when it
  clears. `ROPETEAM_COLLAB_ALERTS=false` silences it.

| Threshold | Value |
|---|---|
| Denial ratio | ≥ 40%, floor of 20 samples |
| Failure ratio | ≥ 10% |
| p99 latency | > 2500ms |
| Seq conflicts | ≥ 5 per 15 min |

Alert lines carry a kind, a route and counts — never a project key, member id,
path or any project text. Asserted by test.

What revocation cannot do — stated in the UI, not buried: *"Revoking stops new
access immediately. It cannot recall context their Claude has already read."* Tool
results land in the collaborator's own `~/.claude/projects` and in their model's
context window, both outside Ropeteam's control.

## 8. Shared project context **[IMPLEMENTED]**

Collab reads the **existing** doc engine, which predates this work:

| Artifact | What it is |
|---|---|
| **PRD** (`kind: 'prd'`) | Six server-owned sections: Overview, Problem & goal, Current state, Requirements & scope, Out of scope, Open questions |
| **Decision log** (`kind: 'decisions'`) | Append-only `{date, title, detail, sessionIds}` entries — including approaches that were *rejected*, which is the highest-value content |

Both are AI-maintained, generated on a project member's own machine, revised as
work lands, and carry `status: 'draft' | 'reviewed'`, a revision number, and a
`stale` flag set by retraction. Every response surfaces that provenance, and in
real sessions Claude relayed it unprompted.

**No new storage was created for Collab.** This was a deliberate architectural
constraint: no Context Hub table, no cache. A materialized cache would need
invalidating by retraction, the history floor, private-session changes, roster
changes and doc revisions — five paths for a query that is already fast.

## 9. MCP architecture **[IMPLEMENTED]**

```
B's Claude (own machine, own subscription)
   │  in-process MCP (type: 'sdk') — no child process, no port, no stdio
   ▼
mcp-context.cjs          tool definitions, untrusted-data framing, rendering
   ▼
context-client.cjs       shape + size only; no credentials, no HTTP of its own
   ▼
sync.cjs                 Ed25519 envelope, org inside the signature,
                         SERIALIZED FIFO (one signed request in flight)
   ▼
POST /api/ropeteam/doc-cached          (existing route, unchanged)
   ▼
DeviceSignatureGuard → DocService.assertReadable → ProjectAccessService
   ▼
ROPE_PROJECT_DOC in the single documents table
```

Four properties, each established empirically:

- **In-process transport.** The Step 2 probe measured all four SDK transports.
  `type: 'sdk'` runs inside the Electron main process: nothing to spawn, no
  credential crosses a process boundary, and no ~30s hang when a server misbehaves.
- **Identity is never model-supplied.** No tool takes `orgId`, `memberId`, `userId`
  or a token. The acting member is whoever the device is enrolled as, proven by the
  envelope signature.
- **One request per orientation.** `/doc-cached` returns the PRD and the decision
  log together, so both tools share a single signed round trip.
- **Serialized transport.** Step 1's FIFO guarantees strictly increasing `seq`.
  Step 2.5 measured the MCP layer as *fully concurrent* (`maxInFlight: 3` driven
  directly), while the model serialized in all five real sessions — so the FIFO
  currently costs nothing and remains the guard if the model ever batches.

## 10. Current MCP tools **[IMPLEMENTED]**

Both `alwaysLoad: true`, which the Step 2.5 probe showed removes a wasted
`ToolSearch` round trip.

### `project_context`

- **Input:** `{ projectKey }`
- **Returns:** project name/key; PRD revision, status, freshness, staleness, source;
  clipped PRD sections; decision **count** plus three recent titles
- **Size:** ~1.3 KB measured; sections clipped at 500 chars with `sectionsClipped`
  reported; a 6×4000-char PRD plus a 300-entry log renders under 6 KB
- **Empty case:** a project with no PRD is normal, not an error

### `project_decisions`

- **Input:** `{ projectKey, query?, limit?, offset? }`
- **Returns:** decisions newest-first with provenance; default 10, max 25;
  title 120 chars, detail 400, 3 session ids
- **Search:** lexical, token-scoped containment — see §19

## 11. Planned MCP tools

| Tool | Status | Note |
|---|---|---|
| `who_knows(path)` | **[SUPPORTED BY PDF] [PLANNED]** | Path → contributors. Needs `org.workDetail`; returns counts and names, never the peer's file list |
| `my_overlaps` | **[PLANNED]** | Not in the PDF's tool list; derived from the PDF's B3 Tier-1 overlap concept |
| `teammate_sessions(project)` | **[SUPPORTED BY PDF]** **[OPEN PRODUCT DECISION]** | Session metadata for a project. Needs a ruling on whether a grant opens session-level data |
| `read_transcript(sessionId)` | **[SUPPORTED BY PDF]** **[OPEN PRODUCT DECISION]** | See §16. Blocked on consent and injection rulings |
| `project_doc(project, kind)` | **[IMPLEMENTED]** | Delivered as `project_context` + `project_decisions` |

## 12. Workbench experience

**[IMPLEMENTED]** — Workbench registers the MCP server automatically when the org
knob is on; the tools appear with no member configuration. The `init` event now
carries `mcpServers: [{name, status}]` so a failed server is debuggable rather than
silently absent.

**[PLANNED]** — a visible indicator of Collab state in the Workbench UI, a
context right-rail, and terminal-Claude registration (which needs a separate stdio
bridge; `type: 'sdk'` serves in-process callers only).

## 13. Collaboration / file awareness

**Partly built, and further along than the PDF assumed.** Collision detection is
already live and always was: `ropeteam.service.ts` runs a deterministic check
inside every sync and emits `COLLISION_DETECTED`; `work-agent.listener.ts` posts
*"Worth a sync — X and Y are editing the same files this week"* to the project room
and DMs both people, deduped once per pair per project per week, gated on
`visibleToAll`. It shares **directories only, never file names**.

What is missing is narrower than "overlap detection":

- **A read path.** The signal is push-only; nothing can ask "am I colliding now?"
- **A live cadence.** Weekly dedupe is right for a chat nudge, useless for a desk banner.
- **File-level detail.** **[OPEN PRODUCT DECISION]** — the brief asks for
  *"Aashish is also working on src/auth/oauth.ts"*, a filename. The shipped surface
  discloses directories only; naming files is a deliberate widening.

Note also that the digest threshold (`sharedFiles ≥ 2`, or 1 file + 2 shared dirs)
would **not** fire on the single-shared-file example in the brief. A live banner
needs its own, more sensitive threshold — a product decision, not a bug.

## 14. Git / committed-change awareness

**[SUPPORTED BY PDF] [PLANNED]** — and the PDF overstates what exists. It says
`git-stat.cjs` and `closure.committed` "already tie sessions to commits". They tie
a session to *the fact that a commit happened* — a boolean. Verified: no SHA,
branch, or remote is captured anywhere.

The cheap unlock is to capture `{sha, branch, remote}` at session close and have
B's client render `git show <sha>` **against B's own clone** — more accurate than
syncing patches, needs no new consent tier, and **no code crosses the network**.

## 15. Security model **[IMPLEMENTED]**

| Control | How |
|---|---|
| Tenant isolation | `PostgresBaseRepository` takes `org_id` from AsyncLocalStorage, never an argument; refuses tenant-scoped writes outside a tenant |
| Project isolation | Grant keyed `(projectKey, memberId)`, resolved through `ProjectRegistry` so aliases match and raw strings never do |
| Identity | Ed25519 device signature; `orgId` is inside the signed message but never the wire body, so an envelope cannot be replayed into another org |
| Anti-replay | Monotonic `seq` + ±5 min skew + serialized FIFO |
| Live membership | The guard re-reads member status on every request |
| No credentials in MCP | Asserted by test: no `ANTHROPIC_*`, `apiKey`, `privateKey`, `device-key`, `accessToken`, `Bearer` in `mcp-context.cjs`; it cannot even `require` `sync.cjs` |
| No second seq allocator | Asserted by test across both new desktop modules |
| Fail-closed | Unknown project, absent grant, throwing settings store, missing org knob — all deny |

### Prompt injection

Decision-log text is written by a model from members' own conversations, so it is
attacker-influenced in the ordinary case. It reaches a Claude holding edit and Bash
tools in a real repository. Mitigations, all implemented:

- Every payload of member-authored text is wrapped in an **UNTRUSTED PROJECT DATA**
  notice that precedes the data (asserted by test) and is delimited.
- `defang()` neutralises `</system-reminder>`, `<ropeteam_context>` and forged
  begin/end delimiters. Hostile content is **preserved, not censored** — project
  history should not be silently edited — but it cannot impersonate the harness.
- The tools return prose and never actions.

This is a real risk reduction and **not a guarantee**. It is the main reason
transcript access remains unshipped.

## 16. Privacy and consent model

**[IMPLEMENTED]** — a grant opens the PRD and decision log and nothing else.
Deliberately unreachable through Collab: raw transcripts, private sessions,
screenshots, DMs, session patches, cost/token figures, and every other project.
`scopes` is stored per grant so a grant issued today cannot start opening a scope
invented later.

**[OPEN PRODUCT DECISION] — transcript sharing.** Members consented to "my team and
managers can read my work". A project grant to a non-teammate is arguably a *new
purpose*. This is a legal/privacy call, not an engineering one, and it gates any
transcript scope. Recommended posture if approved: a second org knob
(`org.projectGrantTranscripts`), **off by default**, with `ROPE_TRANSCRIPT_ACCESS`
audit rows under a new `mcp` kind so the owner sees agent-initiated reads.

**[OPEN PRODUCT DECISION] — retention.** Grants have no expiry today; `expiresAt`
was proposed in the investigation and deliberately **not implemented**. Options: no
expiry, fixed TTL, or auto-revoke on grantee inactivity.

**[OPEN PRODUCT DECISION] — the stale-promise obligation.** The codebase's rule is
that every promise-touching change ships its copy rewrite in the same release
(About page, homepage trust section, FAQ). Collab is promise-touching and that copy
has **not** been written. It must land before external rollout.

## 17. Feature flag and rollout model **[IMPLEMENTED]**

`org.collabMcp` — an org-level knob, server-served through `getCompanionConfig`,
absorbed by `store.cjs` from the **remote** config only. A member cannot enable
their own MCP surface (asserted by test). Absent or false means the desktop starts
no MCP server at all. New orgs default `workDetail` and `transcriptSync` on but
leave `collabMcp` unset, so existing orgs gain nothing until an admin opts in.

`ROPETEAM_MCP=1` remains as a local development override. It cannot widen what the
tools return: every read still passes the device signature and the server's door.

## 18. Failure and error behaviour **[IMPLEMENTED]**

| Condition | Behaviour |
|---|---|
| MCP server fails to connect | Run continues; SDK reports `status: "failed"`; **never fails the query** (measured across three failure modes) |
| Tool handler throws | `isError=true` with the message; session continues |
| Unauthorized project | "Not authorized… this tool cannot widen it. Ask a member of that project for access." |
| Unknown project | A distinct message — never conflated with denial |
| No decisions / no PRD | An explicit empty message with counts, never an error |
| API unreachable | "Ropeteam is unavailable" — flagged as a network, not authorization, problem |
| Invalid tool input | Rejected by zod before the handler runs (`-32602`) |

The distinction between **denied**, **empty**, and **unavailable** is enforced by
separate error codes and asserted by test. In a real session Claude reported *"the
call was denied, not empty"* unprompted.

## 19. Performance and token considerations **[IMPLEMENTED]**

Measured in real sessions: **~2.6 KB** for a full project orientation
(1333 b context + 1312 b decisions), ~16 s wall clock, two tool calls.

Design rules that produce this: pointers before content; counts instead of lists;
hard per-tool byte caps; one signed request serving both halves; `alwaysLoad` to
avoid a `ToolSearch` hop.

**The known search limitation, measured in real use.** The filter is lexical
(token-scoped containment). A log that says "OAuth", "sign-in" and "token" does not
match the query `"authentication"`. Observed:

```
project_decisions {"query":"authentication"}
  → 125 b: No decisions matching "authentication". The project has 5 recorded
           decision(s) — try a broader query or omit it.
Claude: "The keyword filter missed — let me pull the full log."
project_decisions {"limit":25}
  → correct answer: 4 of the 5 decisions were about authentication
```

**Cost: one wasted 125-byte round trip, fully recovered.** The empty-result copy —
which reports the unfiltered count and suggests broadening — is what makes recovery
automatic. Recommendation: **do not redesign search yet.** Revisit when a project
holds a few hundred decisions, where "omit the filter" stops being cheap.

## 20. Out of scope

Explicitly excluded from Collab as scoped:

- **Session patches / uncommitted diffs** — see §II Phase D and the open decisions
- **Gitea / hosting git** — the PDF defers it; nothing in C1/C2 requires it
- **The Office 3D floor** — a separate feature arc in the same brief, unrelated
- **A Context Hub service or cache** — deliberately not built
- **Screenshot sharing, DM access, cost/token exposure**
- **Web-based MCP** — a much larger auth problem

## 21. Future possibilities

Recorded, not committed: a context bundle committed *inside* the repo (so any AI
tool benefits, per the PDF's C2 "portable idea"); PR descriptions drafted from
session evidence; decision↔commit cross-linking; embedding search over decision
entries only (never turns, which would undo encryption at rest); a "who knows what"
contributor map.

## 22. Acceptance criteria

### Met **[IMPLEMENTED]**

1. ✅ B's Claude runs on B's machine, B's subscription; no key is shared
2. ✅ A can invite B to one project; B accepts; B reads that project's context
3. ✅ A pending invitation grants nothing
4. ✅ B cannot read any other project
5. ✅ Revocation denies on the next call
6. ✅ `listTeammateIds` unchanged; no general visibility widening
7. ✅ No transcripts, screenshots, DMs, patches or costs reachable
8. ✅ Identity never model-supplied
9. ✅ Org-level flag, off by default, server-served
10. ✅ Retrieved content framed as untrusted; delimiters unforgeable
11. ✅ Denied / empty / unavailable are distinguishable
12. ✅ Orientation costs ~2.6 KB
13. ✅ MCP failure never fails a session; status visible for debugging

### Not yet met **[PLANNED]**

14. ⬜ Trust copy rewritten (About / homepage / FAQ)
15. ⬜ Collab state visible in the Workbench UI when disabled
16. ⬜ Terminal Claude (outside Workbench) can use the tools
17. ⬜ Rate limiting specific to context routes
18. ⬜ Load and large-project testing

---
---

# PART II — IMPLEMENTATION PLAN

## COMPLETED — Steps 1–6

All verified: API 1003 tests / 76 suites; desktop `pnpm verify` green (152 tests);
web builds.

### Step 1 — Signed-request FIFO **[IMPLEMENTED]**

`sync.cjs` (+58/−3). A promise-chain FIFO around `postSigned`, so envelope creation
and transmission cannot interleave and the server never sees out-of-order `seq`.
Plus a transport seam (`setTransportForTests`) and an out-of-order audit row.

*Why it mattered:* every device-signed route requires strictly increasing `seq`;
two concurrent POSTs could arrive reversed and the lower one is refused 409 as a
replay, with nothing to retry it.

**Tests:** `sync-queue.test.cjs`, 8. Includes 20 concurrent calls with zero 409s
and `maxInFlight === 1`. Verified the suite *fails* (4 of 8) with the queue removed.

### Step 2 — MCP SDK integration probe **[IMPLEMENTED, DISPOSABLE]**

`mcp-probe.cjs` + a flagged spread in `workbench.cjs`. Established against the
installed `@anthropic-ai/claude-agent-sdk@0.3.223`: four transports
(stdio/sse/http/**sdk**); `createSdkMcpServer` requires a real **zod** schema;
a broken server never fails the run; validation precedes the handler.

**Correction it produced:** the investigation wrongly claimed the MCP SDK needed no
new dependency. Under pnpm's strict layout neither `zod` nor
`@modelcontextprotocol/sdk` resolves from `apps/desktop/app`. `zod@3.25.76` was
added as a real dependency in Step 3.

**Documented in:** `docs/collab-mcp-probe.md`. **Still present — delete when Step 7 lands.**

### Step 2.5 — MCP concurrency **[IMPLEMENTED]**

Measured, not assumed: the **MCP transport is fully concurrent** (`maxInFlight: 3`,
505 ms for three 500 ms handlers when driven directly), while **the model serialized
in all five real sessions**, emitting one `tool_use` per message even when told to
parallelize. So the Step 1 FIFO costs nothing today and remains the guard if that
changes. Consequence recorded: don't parallelize reads inside a handler; batch
server-side instead.

### Step 3 — `project_decisions` **[IMPLEMENTED]**

`context-client.cjs` + `mcp-context.cjs`. First real vertical slice: MCP → context
client → existing `/doc-cached` → existing decision log. Bounded, cited,
untrusted-framed. **Tests:** 18.

### Step 4 — Project-scoped Collab access **[IMPLEMENTED]**

`ROPE_PROJECT_ACCESS`; memory + Postgres repository pair; `project-access.service.ts`;
4 JWT routes + 2 device twins; **one** new branch in `DocService.assertReadable`;
notifications by domain event; web collaborators panel and pending-invitations
surface. **Tests:** 18 service + 5 door-integration.

Verified end to end over real HTTP with two separately-enrolled devices: pending
grants nothing → accept opens project-x only → revoke denies immediately → B cannot
self-invite or list another project.

### Step 5 — `project_context` **[IMPLEMENTED]**

Reused the `prd` half of the same `/doc-cached` response that `project_decisions`
was already discarding; factored a shared `fetchDocs()`. **Tests:** +8 (26 total).

### Step 6 — Org flag and dogfooding **[IMPLEMENTED]**

`org.collabMcp` through `getCompanionConfig` → `store.cjs` → the MCP gate. Six real
Workbench sessions across owner / collaborator / unauthorized / revoked / flag-off.
Also surfaced `mcpServers` status in the Workbench `init` event. **Tests:** +3 flag,
+2 Workbench init.

---

## NEXT — remaining phases in dependency order

### Phase A — Disabled-MCP state **[PLANNED]**

**Objective.** Stop an agent going rummaging when Collab is off.

**Why.** Observed in Step 6 dogfooding: with the flag off, Claude did not know the
tools were meant to exist, so it ran `ToolSearch`, then `ls -la`, then
`cat ~/.claude/settings.json` and `~/.claude.json`, then scanned `$HOME` for
`*ropeteam*`. Nothing escaped the machine and real Workbench would prompt on those
Bash calls, but a silently-absent surface makes an agent search a user's config.
That is noisy and privacy-surprising.

- **Files:** `mcp-context.cjs`, `Workbench.tsx`
- **Backend:** none
- **Desktop:** register the server with a single disabled-state tool (or an
  `instructions` block) that says Collab is not enabled for this org and returns no
  data; surface the state in the Workbench UI from the `init` event's `mcpServers`
- **Web / MCP / storage:** none / minor / none
- **Authorization:** none — the disabled tool must return no project data at all
- **Tests:** disabled state registers no readable tool; enabled path unchanged; a
  session with Collab off does not attempt filesystem discovery
- **Depends on:** Step 6
- **Risks:** low. Watch that the disabled tool cannot be coaxed into a real read
- **Done when:** with the flag off, a session is told Collab is unavailable and does
  not search the filesystem for it

### Phase B — `who_knows_path` **[SUPPORTED BY PDF] [PLANNED]**

**Objective.** "Who has worked on `src/auth/oauth.ts`?"

- **Files:** `ropeteam.controller.ts`, a new read path over existing snapshots,
  `context-client.cjs`, `mcp-context.cjs`
- **Backend:** new route + device twin; requires `org.workDetail`; ranked top-10
- **Desktop:** `getPathKnowledge()` + one MCP tool
- **Data/storage:** **none** — derived at read time from `SessionFiles.edited`
- **Authorization:** the project door, plus filtering through `listTeammateIds`
  ∪ grants; must respect `hideFromPeers`. Returns **counts and names, never the
  file list** — file sets are deliberately stripped from every client payload today
- **Tests:** authorized/unauthorized; `workDetail` off → empty + hint, not an error;
  hidden member never surfaces; path traversal (`..`, absolute) rejected
- **Depends on:** Phase A (not strictly), `org.workDetail` on
- **Risks:** medium — the first tool that turns file sets into a per-person fact
- **Done when:** a collaborator can find who knows a file, and a hidden member never appears

### Phase C — Live file overlap **[PLANNED]**

**Objective.** "Is anyone else in the files I'm touching right now?"

- **Files:** `work-overlap.ts` (**unchanged** — the algorithm is done and tested),
  new read route, `context-client.cjs`, `mcp-context.cjs`, `Workbench.tsx`
- **Backend:** a self-only read path — `areaFingerprints` → filter to pairs where
  the actor is one side → filter peers → return the **intersection only**
- **Desktop:** `my_overlaps` tool + a Workbench collision banner
- **Authorization:** self-only as one side. Safe *because* it is an intersection:
  the actor only learns about files they themselves edited
- **Open:** **[OPEN PRODUCT DECISION]** may the live signal name **files**? The
  shipped chat heads-up shares directories only. Also needs a **live threshold**
  distinct from the digest's weekly one, which would not fire on a single shared file
- **Tests:** intersection only; peers filtered; `workDetail` off → empty; threshold
- **Depends on:** the naming ruling; `org.workDetail`
- **Risks:** medium — `listAllSnapshots()` per request is the wrong shape past ~200
  members (see Performance below)
- **Done when:** a collaborator sees a live collision heads-up and never a peer's
  unrelated files

### Phase D — Committed-change awareness **[SUPPORTED BY PDF] [PLANNED]**

**Objective.** Show a teammate's landed work without shipping code over the network.

- **Files:** `git-stat.cjs`, `sync.cjs` (payload), session evidence, later a viewer
- **Desktop:** capture `{sha, branch, remote}` at session close with the existing
  never-throw discipline; strip credentials from the remote
- **Backend:** carry the fields on existing session data — **no new doc type**
- **Web/MCP:** render `git show <sha>` **against the collaborator's own clone**
- **Authorization:** the project door; the SHA is a pointer, not content
- **Tests:** capture failure degrades to no-SHA; credentials stripped; a SHA absent
  from B's clone degrades to "pull, or ask them to push", never an error
- **Depends on:** nothing
- **Risks:** low — strictly better than syncing patches: more accurate, cheaper, no
  new consent tier, and the "your code never leaves your machine" promise holds
- **Done when:** a collaborator can view a teammate's landed change rendered locally

### Phase E — Workbench collaboration UI **[SUPPORTED BY PDF] [PLANNED]**

**Objective.** Make Collab visible where the work happens.

- **Files:** `Workbench.tsx`, `packages/ui` (parity rule — build shared components once)
- **Desktop/Web:** context right-rail (project, docs, collaborators); overlap
  banner from Phase C; MCP status indicator; Settings toggle and terminal snippet
- **Authorization:** none new — read surfaces over existing doors
- **Depends on:** Phases A and C
- **Risks:** low
- **Done when:** a member can see their Collab state without reading logs

**Note:** the PDF's **split-pane diff** (left: my tree, right: their changes) is
achievable at Phase D's *committed* tier. Its *uncommitted* tier is Phase G.

### Phase F — Production hardening **[PLANNED]**

**Objective.** Make it safe at scale, not just correct at demo scale.

- **Backend:** dedicated rate-limit buckets for context routes (the global user
  throttler is 120/min — too loose for an agentic caller); alerting on 403 rate,
  `seq`-conflict 409s, p99 latency
- **Performance:** fix the two scaling shapes named in the investigation —
  `listAllSnapshots()` per overlap request (cache fingerprints ~60 s past ~200
  members), and **`DEFAULT_PAGE_SIZE = 1000` silently truncating** past ~1000
  members, which makes overlaps *quietly wrong* rather than slow. That silent
  failure is the nastiest item in this plan
- **Tests:** load (100 concurrent × 5 calls/turn); a seeded 10,000-session /
  1,200-member org asserting **no silent truncation**; a prompt-injection corpus
- **Depends on:** Phases B–D
- **Risks:** the truncation bug fails silently; it must be found by design review,
  not by a customer
- **Done when:** load-tested, alerted, and large-project correctness asserted

### Phase G — Session patches **[SUPPORTED BY PDF] [OPEN PRODUCT DECISION]**

**Objective.** Show *uncommitted* work in the split pane.

**Recommendation: do not build.** The investigation found three unsolved problems,
all the same root cause — a working tree is shared mutable state with no session
identity:

1. **Unrelated uncommitted work.** A half-finished personal experiment in the tree
   gets uploaded and shown to a teammate.
2. **Attribution.** `files.edited` is capped at 200 and reflects only Claude's own
   edits; hand-edits are invisible. Intersecting under-reports, not intersecting
   over-reports.
3. **Concurrent sessions.** Two sessions in one repo share one working tree; both
   would claim the same diff.

**And the consent basis does not hold.** The 12 Aug "code ships in transcripts"
ruling covers code *in the conversation* — code that passed through the member's
attention. A `git diff` is the entire working-tree delta. The same kickoff document
*already excluded* the smaller category of tool-read file contents. A ruling that
excluded the smaller thing cannot cover the larger one.

Required before any build: a distinct opt-in tier (`org.sessionPatches`), its own
per-device consent timestamp, no retroactive upload, and its own copy rewrite.

### Phase H — Rollout **[PLANNED]**

- **Trust copy** across About / homepage / FAQ — **required**, per the codebase's
  stale-promise rule. Not written yet
- `docs/collab-mcp.md`: tool reference, what a grant opens, terminal registration
- Delete `mcp-probe.cjs` and its `workbench.cjs` hooks
- Enable `org.collabMcp` per org, deliberately
- **Done when:** copy matches behaviour, the probe is gone, and enablement is a
  documented admin action

---

## Open decisions requiring a product-owner ruling

Deliberately unresolved. Each blocks the work named.

| # | Decision | Blocks | Recommendation |
|---|---|---|---|
| 1 | **Does a grant ever open transcripts?** Is a grant to a non-teammate a *new purpose* beyond existing consent? Legal/privacy call | `read_transcript`, `teammate_sessions` | Keep out. If approved: second knob, off by default, `mcp` audit rows |
| 2 | **Raw session access** — may a collaborator see session metadata (titles, dates, sub-tasks) short of transcripts? | `teammate_sessions` | Plausible middle ground; needs its own scope |
| 3 | **Uncommitted session patches** — is the 12 Aug ruling sufficient? | Phase G | No. Needs its own tier (see above) |
| 4 | **Retention / expiry** — do grants expire? `expiresAt` was proposed and **not implemented** | Phase F | 90 days, renewable, auto-revoke on inactivity |
| 5 | **Collaborator permissions** — should an active collaborator ever invite others, or mark a doc reviewed? | Phase E | Keep read-only |
| 6 | **Access expiration UX** — silent lapse, or a warning first? | Phase F | Warn, then lapse |
| 7 | **Notification behaviour** — today one row per (project, member) that *updates* rather than stacking, so a re-invite after a decline produces no fresh bell | Phase A | Acceptable; revisit if members miss invitations |
| 8 | **May the live overlap signal name files?** Shipped surface discloses directories only | Phase C | Yes on a self-only read; it is your own file list |
| 9 | **Live overlap threshold** — the digest's would not fire on a single shared file | Phase C | Separate, more sensitive constant |
| 10 | **Search** — leave lexical, or invest? | — | Leave. Measured cost is one 125-byte round trip, fully recovered |

---

## Recommended MVP

> **"A developer can work on another developer's project using their own Claude Code
> while Claude can access the project's accumulated engineering context."**

### This is already met.

Steps 1–6 deliver the goal end to end, verified in real Workbench sessions. The
minimum set is:

| Component | Status |
|---|---|
| Signed-request FIFO | ✅ Step 1 |
| In-process MCP over the Agent SDK | ✅ Step 2 |
| `ROPE_PROJECT_ACCESS` + invite/accept/revoke/list | ✅ Step 4 |
| One authorization branch in the doc door | ✅ Step 4 |
| `project_context` + `project_decisions` | ✅ Steps 3, 5 |
| Org-level flag, off by default | ✅ Step 6 |
| Untrusted framing, denied≠empty, bounded payloads | ✅ Steps 3–5 |
| Minimal web UI (invite / accept / collaborators) | ✅ Step 4 |

### What MVP still needs before external users

Two items only, both non-negotiable and neither a feature:

1. **Trust copy** (About / homepage / FAQ) — the stale-promise rule. *Phase H.*
2. **Disabled-state handling** — so an org without Collab doesn't have agents
   searching members' home directories. *Phase A.*

### What can wait

Everything else. `who_knows_path`, live overlap, committed-diff awareness, the
Workbench rail, the split pane, rate limiting and load testing are all
*improvements to a working feature*, not prerequisites. Session patches, transcript
access and Gitea should not be built at all until the rulings above exist.

### Recommended order

**Phase A → H (ship) → B → C → D → E → F.** Phase G only if decision 3 is ruled in
its favour, and never before its consent tier exists.
