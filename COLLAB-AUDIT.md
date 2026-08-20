# Ropeteam Collab — Acceptance Test & Architecture Audit

**Date:** 19 Aug 2026
**Org:** Ropeteam Collab Dogfood (`c0d4171b-9bb9-4e27-82e6-e028b9e2ac6e`)
**Stack under test:** API `:3000` · Postgres `:5433` · real Claude CLI over MCP
**Repo ground truth:** 713 commits · 800 tracked files
**Excluded:** 3D Office feature (per instruction)

> **The question:** Does Person B's own Claude actually receive Person A's accumulated project
> context — or is there merely an MCP server that connects?

---

## VERDICT — **PARTIALLY** · confidence **85%**

The core loop **demonstrably works**: Person B's Claude, running on B's machine under B's own CLI,
pulled Person A's real accumulated decisions, spec and live collision data — unprompted, with zero
copy-paste from A. What is *not* yet true is that the knowledge base is deep enough, discoverable
enough, or reviewed enough to carry a real team.

### Evidence classes used in this report

| Label | Meaning |
|---|---|
| **VERIFIED LIVE** | Executed against the running system this session; I read the actual bytes. |
| **VERIFIED FROM CODE** | Read in source; behaviour follows, but I did not trigger this exact path live. |
| **PARTIALLY VERIFIED** | Observed working in one configuration; a material part remains unproven. |
| **UNTESTED** | The environment could not exercise it. *Not* an assertion that it works. |

---

# PART 1 — What is actually implemented

| Area | Status | Evidence | One-line truth |
|---|---|---|---|
| **A · Project docs & context** | IMPLEMENTED | LIVE | PRD + decisions auto-generated from real synced sessions, keyed to the project, readable by B, reaching Claude. |
| **B · Access & grants** | **PARTIAL** | LIVE + CODE | Invite/accept/revoke work live. **No request flow, no discovery** — invite-only. |
| **C · MCP context handoff** | IMPLEMENTED | LIVE | 3 tools, connected, chosen unprompted by real Claude, returning real data. Zero tool errors. |
| **D · Privacy & security** | IMPLEMENTED | LIVE + CODE | Strongest area. No source, hunks, local paths or secrets — at rest or on the wire. |
| **E · Who-knows-this-file** | **PARTIAL** | LIVE | Accurate where sessions were synced; blind everywhere else. Says "nobody" for the busiest files. |
| **F · Overlap / collision** | IMPLEMENTED | LIVE | Numerically exact against ground truth (+348/−1), counts only. Attribution ambiguous. |
| **G · Own machine / subscription** | **PARTIAL** | CODE + PARTIAL | Architecturally incapable of remote execution. But both identities share one macOS user + one Claude login. |
| **Context Hub** | **NOT BUILT** | LIVE | No such component. Name appears only in planning docs. |
| **Session patches / split-pane diff** | **NOT BUILT** | LIVE | Zero code. **The generated PRD claims it is "implemented and verified." It is not.** |

---

## A · Project documentation and context — VERIFIED LIVE

Every sub-question is a yes, and the provenance survives database-level inspection.

- **Auto-generated from real work.** `projdoc:ropeteam-monorepo:prd` carries `model: "codex (member CLI)"`,
  `source: "device"`. The `(member CLI)` suffix is written by the member's own machine, so the doc
  provably came from a locally-run coding agent — not typed by hand, not authored on the server.
- **Server owns the shape; the model only fills prose.** `prepareDoc()` picks the stalest doc, builds
  the evidence block from that project's synced sessions, and owns the prompt. Unknown keys are
  dropped against a fixed `PRD_SECTIONS` skeleton; an empty PRD is rejected outright.
- **Decisions captured and citation-clamped.** 3 entries across 2 decision docs, append-only, capped
  at 5 new per revision / 300 total. Citations are **recomputed server-side** rather than trusted
  from the push (`doc.service.ts:254-257`) — the set of sessions a citation may name is the server's
  fact, not the device's claim.
- **Tied to the project, not a session.** Storage key `projdoc:<projectKey>:<kind>` with its own
  `project_key` column. The `ropeteam-monorepo` PRD cites 4 distinct sessions; none owns the document.
- **Content is real and load-bearing.** The stored claim that the signature covers
  `memberId|orgId|seq|issuedAt|contentHash` matches `ropeteam-crypto.util.ts` exactly, pipe
  separators included.

**Live document inventory:**

```
projdoc:ropeteam-monorepo:decisions | rev 1 | codex (member CLI)          | draft
projdoc:ropeteam-monorepo:prd       | rev 1 | codex (member CLI)          | draft
projdoc:ropeteam:decisions          | rev 1 | claude-opus-4-8 (member device) | draft
projdoc:ropeteam:prd                | rev 2 | claude-opus-4-8 (member CLI)    | draft
projdoc:ropeteam:prd:prev           | rev 1 | claude-opus-4-8 (member device) | draft
```

> ⚠ **Quality caveat (VERIFIED LIVE).** The *decisions* are excellent; the *PRD prose* is uneven. On
> the `ropeteam` project, "Requirements & scope" reduces to "Provide git helpers within the desktop
> application's git layer" — a tautology. One payload carries three different dates for overlapping
> facts (header: spec updated 2026-08-19; freshness line: 2026-08-18; entries stamped 2026-08-19).
> Claude papered over the inconsistency rather than flagging it.

---

## B · Project access and grants — VERIFIED LIVE + VERIFIED FROM CODE

**The grant row is the authority, not the activity roster.** `assertReadable()` in `doc.service.ts`
decides on three axes, in order:

```
1. grant === 'active'              → allow   (project-scoped, re-checked every call)
2. grant === null && onRoster      → allow   (native member — a roster entry belonging to a
                                              grant holder is a CONSEQUENCE of that grant,
                                              so it cannot outlive a revoke)
3. someone ELSE on the roster is   → allow   (the org chart — see risk below)
   a teammate of the caller
                                   → otherwise 403 "This project is not visible to you."
```

**Live confirmation:** both grants are `status: active`, `scopes: ["docs"]`, and exist only for
Person B. Person A holds **no grant row at all** — the owner reaches the project by role. Revoking
flipped B to denied on the very next call; restoring re-admitted them.

```
rope_project_access | ropeteam           | 78c94dd6… | active | ["docs"]
rope_project_access | ropeteam-monorepo  | 78c94dd6… | active | ["docs"]
```

> 🔴 **RISK — revocation has an org-chart escape hatch.** Axis 3 is deliberate and documented
> ("revoking withdraws what the grant gave, not what the org structure gives"), but it means
> **a revoked collaborator who shares a team with — or reports to — anyone on the project roster
> keeps reading the project's docs.** My live revoke test denied cleanly **only because the dogfood
> org contains zero team rows**, making axis 3 vacuous. In a real org where everyone sits on a team,
> revoke may not actually remove access. *This is the single finding I would most want re-tested
> before production.*

> 🔴 **GAP — there is no request flow.** Routes are `invite`, `respond`, `revoke`.
> `ProjectAccessService` contains **zero** `request()` methods. Person B cannot browse projects,
> cannot discover that a project exists, and cannot ask for access. Journey steps 5–6 do not exist:
> access is push-only, initiated by A.

---

## C · MCP and the Claude handoff — VERIFIED LIVE

This is the requirement's load-bearing joint, and it holds.

- MCP registered `--scope local` in B's workspace; handshake reports `{"name":"ropeteam","status":"connected"}`.
- Exactly three tools exposed: `project_context`, `project_decisions`, `who_knows_path`.
- **Real Claude picked them unprompted** from a natural question, in two independent runs, and used
  `who_knows_path` as a genuine people-router — probing seven distinct paths in one run.
- **Zero MCP tool errors** across both runs. The only failures were unrelated Bash permission
  denials — and notably, when Bash was locked down, the MCP layer carried the *entire* knowledge
  load. That is the realistic new-joiner condition.
- Output is defensively framed: `project_context` and `project_decisions` both open with an
  "UNTRUSTED PROJECT DATA" banner plus explicit begin/end delimiters.

> 🔴 **GAP — no project discovery.** Every tool *requires* `projectKey`, and nothing tells Claude
> what keys exist. In my first run Claude simply **guessed** `"ropeteam"`. It guessed right, but the
> directory is named `ropeteam-monorepo` — a different project with different docs. There is no
> `list_projects` tool. A new joiner can silently receive the wrong project's context.

> ⚠ **Minor.** `who_knows_path` carries no untrusted-data banner and no delimiters, unlike its siblings.

---

## D · Privacy and security boundaries — VERIFIED LIVE + VERIFIED FROM CODE

The strongest area. Checked both at rest and on the wire; I did not take the code's word for it.

| Probe | At rest (Postgres, all rows) | On the wire (7 reads B can perform) |
|---|---|---|
| Diff hunks `@@ -` / `diff --git` | **0 rows** | clean |
| Absolute local paths `/Users/` | **0 rows** | clean |
| Keys/secrets (`PRIVATE KEY`, `sk-ant`, `.pem`, `.env`) | **0 rows** | clean |
| Bearer tokens / `ed25519=` / enrollment tokens | — | clean |
| Passwords / `apiKey` | — | clean |
| Transcript documents (transcriptSync OFF) | **0 rows** | not exposed |
| Email addresses | — | 1 — **B's own**, in the collaborators panel |

The single email hit is **not a leak**: it is the caller's own address, returned by the collaborators
list. Person A's address does not appear, because A is the owner and holds no grant row.

- **Identity is never model-supplied.** Tool schemas expose only `projectKey`, `path`, `query`,
  `limit`, `offset`. There is deliberately no `memberId`/`orgId`/token parameter — the acting member
  is whoever the device is enrolled as, proved by the envelope signature. A prompt-injected model
  cannot impersonate anyone. (`mcp-context.cjs:482`)
- **Org scoping enforced at the guard.** `DeviceSignatureGuard` is the tenant entry point for every
  device-signed route; the org comes from the server-side device record and is baked into the signed
  message, so an envelope signed for org A cannot be replayed into org B even by a member of both.
  Five orgs share the `documents` table, partitioned by `pk`.
- **Revocation enforced live**, on every read — not cached at session start.
- **Overlap ships counts, never content** — `uncommittedShapes()` emits `{path, added, removed}` only.

> **UNTESTED:** whether collaborators can see *each other's* email addresses. The panel returns an
> `email` field per grant row, and only one grant holder exists, so I could not observe the
> two-collaborator case without creating a third user.

---

## E · Who-knows-this-file — VERIFIED LIVE (partial coverage)

Where it has data it is precise — real people, real session counts, real timestamps:

```
who_knows_path("apps/desktop/app/electron/git-stat.cjs")
  → Dogfood Collaborator  · 1 session · last touched 2026-08-18T18:55:34Z
  → Aashish (dogfood)     · 1 session · last touched 2026-08-18T18:55:05Z
```

But coverage is the problem, and it is severe:

```
who_knows_path("apps/api/.../device-signature.guard.ts") → no recorded edits
who_knows_path("apps/api/.../doc.service.ts")            → no recorded edits
```

> 🔴 **This is the headline weakness.** Knowledge comes *only* from sessions synced through Ropeteam
> — never from git history, which holds **713 commits** of ground truth. The tool confidently
> answers "nobody" for the most heavily-worked files in the repository. In one live run Claude asked
> exactly the question the feature exists to answer — *"who should I ask about the device
> authentication code?"* — and concluded: **"Who to ask about device auth: nobody, per Ropeteam."**
> It correctly ruled out a path-format error first, so the gap is real, not a lookup bug.

---

## F · Overlap and collision awareness — VERIFIED LIVE

Works, and is exact rather than decorative. Ropeteam reported:

```
Aashish (dogfood): apps/desktop/app/electron/git-stat.cjs (+348 −1 uncommitted)
```

Independent read-only verification against Person A's checkout:
`1 file changed, 348 insertions(+), 1 deletion(-)`. **A real detection of a real collision, matching
to the line.**

The detector is conservative by design (`work-overlap.ts`): edits only (reading isn't colliding),
lockfiles and generated paths stoplisted, and separate thresholds for the retrospective digest
(`collisionPairs`) versus the live desk signal (`liveCollisionPairs`).

> 🔴 **GAP — attribution is ambiguous, and it measurably cost the warning.** The peer renders only as
> a display name. In **both** live runs Claude concluded the collision was probably the user's own
> second checkout — *"that reads as your own other session rather than a teammate collision."* The
> signal was correct and Claude discounted it, because nothing distinguishes another member from
> your own other device.

---

## G · Own machine, own subscription — VERIFIED FROM CODE + PARTIALLY VERIFIED

**What is verified:** Claude ran as a local process in Person B's own workspace, driven by B's own
CLI, reaching Ropeteam over a stdio MCP bridge. Ropeteam never proxies a model call — it returns
*text*, and inference happens in B's CLI. **There is no execute endpoint anywhere in the API**, so
remote execution on A's machine is not merely disabled, it is architecturally absent. No Anthropic
credential appears anywhere in `sync.cjs`, `mcp-context.cjs` or `context-client.cjs`.

> ⚠ **Honest limitation.** Both identities live on **one macOS user account under one Claude login**.
> I therefore cannot claim to have proven *subscription separation* — only that the architecture
> provides no mechanism to share or borrow credentials. Genuine two-subscription verification
> requires a second machine with a second Anthropic account, which this environment does not have.
> **UNTESTED, not passed.**

---

# PART 2 — The end-to-end journey, as it exists today

| # | Step | Reality today | Evidence |
|---|---|---|---|
| 1–2 | A works; Claude produces session data | Works. 5 sessions on A's snapshot, 1 on B's — real titles, summaries, file sets. | LIVE |
| 3 | Ropeteam syncs the context | Works. Device-signed envelopes; 668 `rope_event` rows. | LIVE |
| 4 | PRD / decisions become available | Works. 5 project-doc rows; `ropeteam:prd` at revision 2 with retained `:prev`. | LIVE |
| **5** | **B finds the project** | **Does not exist.** No discovery, no project list, no search. | **MISSING** |
| **6** | **B requests access** | **Does not exist.** Zero request endpoints. Invite-only, pushed by A. | **MISSING** |
| 7 | A grants access | Works, via the Collaborators panel (`CollaboratorsPanel.tsx`) or the API. | LIVE |
| 8 | B accepts | Works. `respond` endpoint; grant carries `respondedAt`. | LIVE |
| 9 | B gets correct permissions | Works. `scopes: ["docs"]`, project-scoped, re-checked per call. | LIVE |
| 10 | B connects their own Claude to MCP | Works. One `claude mcp add`; reports `✔ Connected`. | LIVE |
| 11 | B opens the project locally | Works — an ordinary local checkout. | LIVE |
| 12–14 | B asks naturally; Claude calls tools and receives context | **Works — this is the money shot.** All three tools chosen unprompted; A's real decisions, spec and collision data returned. | LIVE |
| 15 | Claude understands without A explaining | **Partially.** B no longer needs to ask about the signing invariant, cross-org replay rationale, or roster-is-not-authz. B *still* must ask who owns device auth; orientation facts came from repo files, not Ropeteam. | PARTIAL |
| 16–17 | B works; Ropeteam detects knowledge/overlap | Works for overlap; thin for file knowledge (see E). | LIVE |
| 18–19 | B sees collaboration context; continues on own machine | Works, with the subscription caveat in G. | PARTIAL |
| 20–21 | A and B overlap; what each side sees | Works and is exact: shared path plus `+348 −1`. Neither side sees the other's source, diff, or wider file list. | LIVE |
| 22–23 | Revoke B, immediately retry same calls | Works. All three tools returned *"Not authorized: that project is not visible to you"* in the same live session. | LIVE |
| 24 | What legitimately remains | Correct. New reads denied; what was already in Claude's context window stays there, and Claude described the boundary accurately when asked. | LIVE |

---

# PART 3 — Current architecture

```
┌─ PERSON A's MACHINE ─────────────────────────────────────────────────────┐
│  Claude A (A's own CLI + subscription)                                   │
│      │  local session transcripts, file edits, git state                 │
│      ▼                                                                   │
│  Ropeteam Desktop (Electron)                                             │
│    · sync.cjs      — builds + signs envelopes                            │
│    · git-stat.cjs  — commit metadata + uncommitted COUNTS                │
│    · doc-gen.cjs   — runs A's local CLI on a SERVER-supplied prompt      │
└──────────┬───────────────────────────────────────────────────────────────┘
           │  ① SYNC — periodic, device-signed
           │     auth: Ed25519 over memberId|orgId|seq|issuedAt|contentHash
           │     sends: session titles, summaries, EDITED FILE PATHS,
           │            commit metadata, uncommitted line COUNTS
           │     never:  source code, diff hunks, absolute paths, secrets
           ▼
┌─ SERVER ─────────────────────────────────────────────────────────────────┐
│  NestJS API :3000                                                        │
│    DeviceSignatureGuard ← the tenant entry point. orgId comes from the   │
│      server-side device row, NEVER from the payload; replay across orgs  │
│      is impossible because orgId is inside the signed message.           │
│           ▼                                                              │
│  Postgres :5433 — single `documents` table, partitioned by pk = orgId    │
│    rope_event 668 · rope_project 2 · rope_project_doc 5 · rope_snapshot 2│
│    rope_project_access 2   ← the grant rows = the authorization authority│
│           ▼                                                              │
│  Derived layer                                                           │
│    ProjectRegistry     — roster from synced activity (TOUCH, not rights) │
│    doc.service         — PRD + decisions, server-owned prompt & skeleton │
│    work-overlap.ts     — fingerprints → pairwise → collision pairs       │
│    path-knowledge      — who touched which path                         │
│           ▼                                                              │
│  ACCESS CONTROL — assertReadable(), evaluated on EVERY read              │
│    1. active grant → allow   2. native roster (no grant) → allow         │
│    3. org chart teammate → allow   ⚠ survives revoke                     │
└──────────┬───────────────────────────────────────────────────────────────┘
           │  ② CONTEXT READ — live, on-demand, per tool call
           │     auth: same Ed25519 device envelope (B's device)
           │     authz: re-checked here, so revoke lands on the NEXT call
           ▼
┌─ PERSON B's MACHINE ─────────────────────────────────────────────────────┐
│  Ropeteam MCP (stdio bridge for terminal Claude; in-process for Workbench)│
│    project_context(projectKey)                                           │
│    project_decisions(projectKey, query?, limit?, offset?)                │
│    who_knows_path(projectKey, path)                                      │
│    ⚠ no memberId/orgId/token parameter — identity is the DEVICE's        │
│      ▼  plain text + untrusted-data banner                               │
│  Claude B (B's own CLI + subscription) — all inference is LOCAL          │
│  ⚠ no execute endpoint exists anywhere; A's Claude is never invoked      │
└──────────────────────────────────────────────────────────────────────────┘
```

### Per-arrow detail

**① Sync (A → API)** — *synced, periodic.*
Auth: Ed25519 device signature. Authz: device must be `active` and member `active`, re-checked live.
Moves: session titles/summaries, edited file paths, commit metadata, uncommitted `{path, added, removed}`.
Stored: `rope_event`, `rope_snapshot`, `rope_project`. **Never moves:** source, diff hunks, absolute
paths, credentials.

**② Context read (API → B's MCP → Claude B)** — *live, on-demand, per tool call.*
Auth: B's own device envelope. Authz: `assertReadable()` re-evaluated on every single call — this is
why revoke lands immediately. Moves: rendered text only. **Never moves:** anything the privacy table
above shows as clean.

### Component roles

| Component | Role today |
|---|---|
| **Electron desktop** | The only thing holding a device key. Signs every envelope, collects git evidence, runs the member's own CLI for doc generation. Never persists a JWT. |
| **Workbench** | Desktop UI surface; hosts the in-process MCP server. Not required for terminal-Claude — the stdio bridge covers that independently. |
| **API** | Owns authorization, the doc prompt, the doc skeleton, citation validation. Trusts the device for nothing but its signature. |
| **Postgres** | One `documents` table with a type discriminator, partitioned by org. Five orgs coexist in the dogfood DB. |
| **Project registry** | Derives the roster from synced sessions. Records *touch*, explicitly not permission. |
| **Project access / grants** | Explicit rows, per project, per member, with scopes. The authority for collaborator access. |
| **Transcript sync** | Org knob, currently **OFF**. Zero transcript rows stored. Turning it on implies `workDetail`. |
| **Project docs / PRD** | Six fixed sections, model fills prose only, revisions retained (`:prev`). |
| **Decisions** | Append-only, server-validated citations, capped 5/rev and 300 total. **The highest-value payload in the system.** |
| **workDetail / file sets** | ON. Gates whether edited file paths are shared — the input both overlap and who-knows depend on. |
| **git-stat / commit evidence** | Metadata and line counts only. Never content. |
| **Overlap detection** | Set arithmetic over edited-file fingerprints; separate thresholds for digest vs live desk signal. |
| **MCP** | The delivery channel to another developer's Claude. Three tools, device-authenticated, authz re-checked per call. |
| **Context Hub** | **NOT IMPLEMENTED.** Appears only in planning docs. |
| **Session patches** | **NOT IMPLEMENTED.** No code, no doc type, no viewer. |

---

# PART 4 — What is missing

## ✅ Working today

- Auto-generated PRD + decisions from real synced work, keyed to the project
- Explicit, project-scoped grants with invite / accept / revoke
- MCP connects and real Claude picks the tools unprompted
- A's accumulated decisions reach B's Claude with no copy-paste from A
- Live collision detection, numerically exact, counts only
- Revocation enforced on the next call, live in-session
- Privacy boundary holds at rest and on the wire
- Identity is device-proved, never model-supplied

## ⚠ Partially working

- **`who_knows_path`** — accurate but blind outside synced sessions; says "nobody" for the busiest files
- **PRD prose** — decisions are sharp, spec sections drift into tautology; internal date inconsistencies
- **Overlap attribution** — display name only, so Claude twice mistook a teammate for the user's own checkout
- **Own-subscription rule** — architecturally sound, never tested with two real accounts
- **Untrusted-data framing** — present on two tools, absent on `who_knows_path`

## ✗ Not yet implemented

- **Project discovery** — no way for B to see what projects exist
- **Access requests** — invite-only; B cannot ask
- **Context Hub** — planning docs only
- **Session patches / split-pane diff** — zero code
- **Human review of generated docs** — everything sits at `status: draft`

## 🔴 Risks & design gaps

1. **Revoke may not revoke.** The org-chart axis keeps doc access for a revoked collaborator who
   shares a team with any roster member. Passed live *only* because this org has zero teams.
2. **Claude guesses the project key.** With no discovery tool, a wrong guess silently returns another
   project's context.
3. **The PRD asserts things that are false.** It states session patches are "implemented and
   verified." They do not exist. A generated doc presented as project truth can mislead a new joiner.
4. **The reservoir is nearly empty.** 3 decisions, 2 projects, unreviewed drafts — against 713
   commits of real history the system cannot see.
5. **Cold-start dependency.** Value requires A to have synced sessions through Ropeteam; git history
   alone contributes nothing.

---

# PART 5 — Final verdict

> **"Does the current Ropeteam collaboration implementation satisfy the requirement my boss
> originally described?"**

## **PARTIALLY** — confidence **85%**

### Strongest evidence

In a fresh session on Person B's workspace, driven by B's own Claude CLI, I asked a natural question
and **named no tool**. Claude independently called all three Ropeteam tools and received Person A's
real accumulated context — including the exact Ed25519 signing invariant, the cross-org replay
rationale, and the roster-is-not-authorization rule. It then verified those claims against the code
and correctly extrapolated an unstated hazard from them. Alongside that, it was told a teammate had
348 uncommitted lines in the very file it was about to edit — a figure matching Person A's working
tree exactly.

**Person A explained nothing. Nothing was copied or pasted.** That is the boss's requirement, working.

### Biggest missing piece

Not the plumbing — the **reservoir**. The pipes are sound and the privacy model is genuinely good,
but the knowledge base is three decisions and two draft documents deep, and `who_knows_path` is blind
to 713 commits of git history. The feature that most directly serves "don't make the owner re-explain
things" — *who should I ask about this file?* — currently answers "nobody" for the most important
files in the repository. Close behind: B cannot discover or request a project at all.

### What you can demonstrate right now

- A second developer's Claude pulling the first developer's decisions, unprompted, on the second
  developer's machine
- A live collision warning that is exact to the line, with no source code disclosed
- Revocation cutting off access mid-session, on the very next tool call
- A generated PRD and decision log whose technical claims check out against the code

### Required before production

1. **Close the revoke escape hatch** — or state explicitly that grants are additive to org-chart
   visibility and cannot withdraw it. A security-boundary decision, not a bug fix.
2. **Add project discovery** (a `list_projects` tool) so Claude stops guessing keys, and an
   access-request flow so B can ask rather than wait.
3. **Seed `who_knows_path` from git history**, not only synced sessions. This single change converts
   the weakest feature into the strongest.
4. **Distinguish a teammate from your own second device** in the overlap line.
5. **Add a human review step** before generated docs are served as project truth — the false
   session-patch claim is exactly the failure mode.
6. **Re-run the own-subscription test** on two machines with two Anthropic accounts. Today it is
   unproven, not passed.

---

# DEMO SCRIPT — 2–3 minutes

Everything below is live and currently working. Have two terminals open beforehand: Person A's
checkout, and the collaborator workspace.

**0:00 — Frame it in one line**
> "I have months of project context in my Claude. A new joiner has their own Claude, their own
> laptop, their own subscription. **Watch how much I have to explain: nothing.**"

**0:20 — Show the grant**
Open the project's Collaborators panel in the web UI. One row, one person, scope `docs`.
> "Access is an explicit grant, scoped to **this one project** — not the whole org, and not simply
> because they showed up in the activity log."

**0:40 — Switch to the collaborator's terminal (the money shot)**
In the collaborator workspace, ask *a natural question with no tool named*:
> **"What does Ropeteam know about ropeteam-monorepo, and what should I know before I start working
> on it?"**

Let them watch Claude decide, on its own, to call `project_context` and `project_decisions`.
Name the project explicitly — do not let it guess the key.

**1:20 — Read one decision out loud**
Point at the returned signing invariant `memberId|orgId|seq|issuedAt|contentHash` and the reason
orgId stays off the wire.
> "That's a real architectural invariant from my sessions. I didn't type it into this terminal. On
> day one, that's a question they'd have interrupted me for."

**1:50 — The collision**
Show the overlap line: same file, `+348 −1` uncommitted.
> "It knows we're both in that file and **how big** the other change is — and it has shared **no
> source code and no diff** to tell me. Just the shape."

**2:20 — Revoke, live**
Revoke the grant from the web UI, then re-run the same question in the still-open Claude session.
> "Same session, same tools — **'not visible to you.'** Access is checked on every call, not cached
> when they connect."

**2:45 — Close honestly (it buys you credibility)**
> "The pipe works end to end. What it needs next is **depth**: today it only knows work that was
> synced through it, so 'who knows this file' is still thin, and there's no way yet for someone to
> **request** access — I have to invite them."

### ⚠ Two things to avoid on stage

- **Do not let Claude guess the project key** — say `ropeteam-monorepo` explicitly, or it may
  silently answer about the other project.
- **Do not demo `who_knows_path` on an API file** — it will return "no recorded edits." Use
  `apps/desktop/app/electron/git-stat.cjs`, which has real synced history.

---

*Audit performed 19 Aug 2026 against the live dogfood stack — API :3000, Postgres :5433, real Claude
CLI over MCP. No application source was modified and no dependencies were changed. The 3D Office
feature was excluded entirely per instruction. Claims labelled VERIFIED LIVE were re-executed this
session rather than carried over from earlier agent reports; two background audit workflows
contributed evidence but each lost several agents to an Anthropic session limit, so their unverified
claims were re-checked directly or marked UNTESTED.*
