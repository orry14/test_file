# Ropeteam Collab — Implementation Report

**Baseline:** [COLLAB-AUDIT.md](COLLAB-AUDIT.md) (PARTIALLY / 85%)
**Plan:** [COLLAB-PLAN.md](COLLAB-PLAN.md)
**Date:** 20 Aug 2026
**Verified against:** live dogfood stack — API `:3000` (`db=postgres`), Postgres `:5433`, real Claude CLI over MCP, two enrolled devices.

---

## 1. Verdict

# PASS — with two stated limits

The boss's requirement is **met and demonstrated live**: Person B's own Claude, on B's machine
under B's own CLI, discovered the correct project without guessing, retrieved Person A's
accumulated decisions and spec, and could be cut off instantly by revoking the grant.

The two limits, stated plainly rather than buried:

1. **Own-subscription separation remains UNTESTED**, not passed. Both identities live on one macOS
   user account and one Claude login. What is proven is the *absence of any mechanism* to execute
   remotely or share credentials — see §5.
2. **The knowledge base is still young.** The plumbing is now correct and the coverage gap in
   `who_knows_path` is closed, but a project only becomes genuinely self-explaining after real teams
   have worked in it for a while.

### The evidence that decides it

Real Claude CLI, fresh session, collaborator workspace, natural prompt, no tool named:

```
1. mcp__ropeteam__project_list       {}
2. mcp__ropeteam__project_context    {"projectKey":"ropeteam"}
3. mcp__ropeteam__project_decisions  {"projectKey":"ropeteam","limit":25}
```

It called discovery **first**, with no arguments, then used the exact key it was given. Asked what a
new joiner should know, it wrote:

> *"Your account can read two projects, and the names are a trap… Your checkout is literally a
> monorepo (`apps/` + `packages/`), so `ropeteam-monorepo` is the intuitive guess — and it's wrong.
> It would have handed you a confident, plausible, entirely unrelated picture."*

That is the audit's single worst finding — Claude guessing a project key and reading the wrong
project's context — identified and avoided by the model itself.

---

## 2. Files changed

**21 source files** across four packages, plus **10 test files** (6 new). No 3D Office code touched.

### Contracts
| File | Change |
|---|---|
| `packages/contracts/src/index.ts` | `ProjectAccessStatus` gains `requested`; new `ProjectListing`; new `PrdConfidence`; `PrdSection.confidence` |

### API
| File | Change |
|---|---|
| `ropeteam/project-standing.ts` | new `grantRevoked()` — narrower than `grantWithdrawn` on purpose |
| `ropeteam/doc.service.ts` | **axis-0 revoke deny**; `listProjectsFor()`; completion-claim validator; landed-work evidence block |
| `ropeteam/doc-claims.ts` | **new** — the anti-hallucination detector |
| `ropeteam/doc-llm.client.ts` | leave-empty permission for every section; implementation-status rule; confidence grading |
| `ropeteam/project-access.service.ts` | `request()` and `decide()` |
| `ropeteam/live-overlap.service.ts` | `OverlapRelation`, set server-side |
| `ropeteam/ropeteam.controller.ts` | 6 new routes (3 JWT + 3 device twins) |
| `ropeteam/ropeteam.types.ts` | `RopeProject.discoverable` |
| `ropeteam/ropeteam.events.ts` | access-changed union gains requested/approved/rejected |
| `ropeteam/dto/project-access.dto.ts` | `RequestAccessDto`, `DecideAccessDto` |
| `notifications/*.ts` | `project_access_requested` notification |

### Desktop
| File | Change |
|---|---|
| `electron/mcp-context.cjs` | `untrusted()` wrapper on every branch; `project_list` + `request_project_access` tools; git-history merge; `relation` rendering; `recordUpdatedAt` |
| `electron/context-client.cjs` | `getProjectList`, `requestProjectAccess`, relation whitelisting, `MAX_PROJECTS` |
| `electron/sync.cjs` | `projectList`, `requestProjectAccess`, `decideProjectAccess` |
| `electron/git-stat.cjs` | **`gitPathContributors()`** — local, names + counts only |
| `electron/mcp-register.cjs` | **new** — automatic `claude mcp add --scope user` |
| `electron/main.cjs` | `registerMcpAfterEnroll()` on both enrollment paths |

### Web
| File | Change |
|---|---|
| `services/api.ts` | `requestProjectAccess`, `decideProjectAccess`, `visibleProjects`, `ApiProjectListing` |
| `components/Projects/CollaboratorsPanel.tsx` | approve / decline buttons for `requested` rows |

---

## 3. Features implemented

| # | Requirement | Status | Where proven |
|---|---|---|---|
| 1 | Project discovery | **DONE** | live: `project_list` returned exact keys; Claude called it first |
| 2 | Access request flow | **DONE** | live: request → owner approves → access begins |
| 3 | `who_knows_path` coverage | **DONE** | live: files that answered "nobody" now name a contributor |
| 4 | Overlap attribution | **DONE** | `relation` field; 4 API + 4 desktop tests |
| 5 | Revoke authorization | **DONE** | live with a real team row + control experiment |
| 6 | Context quality | **DONE** | confidence grading, one-date fix, landed-work evidence |
| 7 | No false claims | **DONE** | validator + 14 regression tests on the exact audit sentence |
| 8 | MCP UX | **DONE** (one caveat) | auto-registration at enrollment; 8 tests |
| 9 | Own-machine proof | **PARTIAL** | 8 structural tests; subscription separation UNTESTED |
| 10 | Context reservoir | **DONE** | landed-work block from existing commit metadata |
| 11 | MCP safety | **DONE** | every tool, every branch framed; injection + identity tests |
| 12 | Privacy preserved | **DONE** | dedicated non-regression harness |

### The five that mattered most

**Requirement 5 — revoke was genuinely broken, and is now genuinely fixed.**
`assertReadable()` gained an axis-0 denial keyed on `revoked`, deliberately narrower than the
existing `grantWithdrawn` (which also covers `pending` and `declined` — using it would have locked
someone out the moment they were *invited*).

Proven live, with the control experiment that makes it meaningful:

```
grant = declined + shares team "Platform" with a roster member  →  ALLOWED   ← axis 3 is live
grant = revoked  + shares team "Platform" with a roster member  →  DENIED    ← the fix
   project docs / who_knows_path / overlaps / commits — all four denied
```

Without the control, the deny test would have proven nothing. It shows the org-chart axis really
does grant access, and that the tombstone is the only thing closing it.

I also verified the fix is not cosmetic by neutralising the guard and re-running: **3 of the new
tests fail without it, all pass with it.**

**Requirement 1 — discovery, two tiers that never blur.** A `discoverable` flag (default OFF)
resolves the deadlock between "only list what they can access" and "let them request what they
can't". `mine` is computed by calling the *same* `canRead` door as every other read, so a revoke
drops a project off the list on the next call for free.

**Requirement 3 — `who_knows_path` reads the reader's own clone, and uploads nothing.**
The audit's example file is the proof:

```
before:  device-signature.guard.ts → "No recorded edits"
after :  device-signature.guard.ts → Abhijith Babu — 2 commit(s), last 2026-07-24
```

Nothing new is sent to Ropeteam. The person asking already has the whole history on their disk and
can run `git log` themselves, so reading it locally discloses nothing that was not already theirs.
Uploading it would have meant putting author names and email addresses into Ropeteam — PII the
product does not hold — and would have strained the promise repeated in every context reply that
*"Ropeteam stores commit metadata only."* Only `%an` and `%cI` are read: no commit subjects (free
text that carries incident detail), no emails, no patch text.

**Requirement 7 — the false claim is now rejected at the door.** The audit found the PRD stating
session patches "have been implemented and verified" when zero such code existed. A completion claim
now requires a *witness*: `committed: yes` in the evidence, which is the one signal produced by the
member's own git rather than by a model summarising a session title. `saveDoc` rejects the document
and the previous revision stands.

**Requirement 8 — no more `claude mcp add`.** `--setup` previously only *printed* a string. Now
enrollment spawns the member's own `claude` binary with `--scope user`, idempotently, failing soft
to the printed instructions.

---

## 4. Tests run and results

| Suite | Command | Result |
|---|---|---|
| API | `pnpm --filter ropeteam-api test` | **1177 passed / 88 suites** |
| Desktop | `node --test electron/*.test.cjs` | **449 passed, 1 failed** (pre-existing, see below) |
| API typecheck | `tsc --noEmit` | clean |
| Web typecheck | `tsc --noEmit` | clean |
| API lint | `eslint 'src/**/*.ts'` | **0 errors**, 2 warnings (both pre-existing) |
| Build | `pnpm build` | all packages Done |

**New tests: 63** across 6 new files and 4 extended ones.

### The one failure, reported honestly

`incremental-scan.test.cjs › a duplicated requestId across files is counted once` fails — and
**failed before this work**. Evidence: the test and its only dependency (`dataReader.cjs`) are
byte-identical to HEAD, it imports nothing I touched, and it fails in isolation. I did not fix it
because it is outside this scope; flagging rather than silently absorbing it.

### Where a test's premise was wrong, I changed the test — and said so

Three assertions encoded behaviour this work deliberately reverses. Each is annotated in place:

- `context-client.test.cjs` asserted that an **empty** result carries *no* untrusted framing. That
  reasoning was wrong — the reply still quotes the caller's own `projectName` and `query`, and an
  unframed branch is exactly what an injection aims for. Framing is now unconditional.
- `doc.service.spec.ts` matched the revoke message `/not visible/`; it is now `/revoked/`. The
  denial is unchanged. I added a companion test proving a stranger with **no** grant still gets the
  indistinguishable generic message, so the prober's view did not improve.
- Three tool-surface pins listed exactly three tools. They now list five. These pins exist to make
  adding a tool *deliberate*, not impossible — and they did their job by failing.

---

## 5. Security and privacy checks

**Preserved, verified:** the Ed25519 device-signed model, project-scoped authorization, org tenancy
via `DeviceSignatureGuard`, and identity-from-device (no tool exposes `memberId`/`orgId`/token — now
pinned by a schema test that scans every tool's parameters).

| Check | Result |
|---|---|
| Untrusted framing on every tool, every branch | **PASS** — `who_knows_path` had none at all; `project_decisions` and `project_context` lost it on their empty branches |
| Delimiter / reminder injection via tool arguments | **PASS** — exactly one real delimiter survives |
| Identity cannot come from the model | **PASS** — schema invariant test |
| Discovery leaks no context | **PASS** — a discoverable project exposes name, key, head-count; no docs, decisions, sessions or member names |
| A `requested` row grants nothing | **PASS** — live and unit |
| Revoked member cannot re-request | **PASS** |
| Nobody can approve their own request | **PASS** |
| Undiscoverable project is not enumerable | **PASS** — answers as if it does not exist |
| No source, diffs, absolute paths or credentials added by the client | **PASS** |
| Git scan reads names/dates only | **PASS** — `%an%x00%cI`; no `%s`, no `%ae`, no patch |
| Git scan refuses absolute paths and `..` | **PASS** |
| Local git history never uploaded | **PASS** |
| No remote-execution route exists | **PASS** — every route scanned against execution-shaped patterns |
| No Anthropic credential in the Collab path | **PASS** |
| Every MCP tool returns text, never an action | **PASS** |

**A finding worth recording in Ropeteam's favour:** `claude-cli.cjs` explicitly deletes
`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `CLAUDE_CODE_OAUTH_TOKEN` from the child environment
*"to force the logged-in session"*. The product actively prevents billing anything but the member's
own subscription.

### What the tests cannot prove

They prove the **absence of a mechanism**: no execution route, no credential in the path, no
subprocess in the Collab surface, text-only tool returns. They **cannot** prove two humans used two
different Anthropic accounts — that is a fact about two machines, not about this repository. Any
report claiming otherwise is overstating. **UNTESTED, not PASS.**

---

## 6. Remaining limitations

1. **Own-subscription separation is unproven.** Needs a second machine and a second Anthropic account.
2. **`discoverable` has no admin UI.** The flag works end to end; setting it currently means a direct
   database update. A toggle on the project page is the obvious next slice.
3. **Revoke has no device twin.** It remains JWT-only (web UI / API), unchanged from before.
4. **Historical contributors are git identities, not Ropeteam members.** They may not be on the team
   any more. The output says exactly that rather than implying otherwise.
5. **Auto-registration needs Claude Code installed and findable.** If it is not, the member gets the
   printed command — the previous behaviour, as a fallback rather than the default.
6. **The claim validator targets one failure mode** — past-tense completion language. It is not a
   general truthfulness check, and does not try to be.
7. **The reservoir is still young.** 3 decisions and 2 draft docs. The pipes are right; depth accrues.
8. **One pre-existing desktop test fails** (§4).

---

## 7. The complete new-employee workflow

```
PERSON A  (already has months of context)
  1. Works normally with Claude Code. Ropeteam Desktop syncs session metadata,
     edited file paths and commit metadata — never source.
  2. PRD and decision log generate themselves from that work.
  3. Marks the project discoverable, or simply invites B directly.

PERSON B  (day one)
  4. Installs Ropeteam Desktop, signs in with their company email + OTP.
        → MCP registers itself with B's own Claude Code. No terminal command.
  5. Opens Claude Code in their own checkout and asks a normal question.
        → Claude calls project_list, gets exact keys, does NOT guess.
  6. If B has no access yet:
        Claude calls request_project_access, or B asks in the web app.
        → A sees "asked to join" in the Collaborators panel and clicks ✓.
        → Nothing is readable until that click.
  7. B asks: "what should I know before working on this?"
        → project_context + project_decisions return A's accumulated context,
          labelled draft/reviewed, with one consistent date and a freshness line.
  8. B asks who owns a file.
        → who_knows_path returns Ropeteam session activity AND historical git
          contributors, in two clearly separated lists.
  9. B starts working. If A is in the same file, B's Claude is told:
        "Aashish (another member of your organization): git-stat.cjs (+348 -1 uncommitted)"
        — counts only, no code, no diff, and no ambiguity about who that is.
 10. Inference runs entirely on B's machine under B's own subscription.
        Ropeteam returns text and has no route that could run anything.

REVOKING
 11. A revokes in the Collaborators panel.
        → B's very next tool call: "Your access to this project was revoked."
        → Including when B shares a team with A. That is the fix.
```

**Steps 4–8 require no explanation from Person A at any point.**

---

## 8. Demo script (2–3 minutes)

**0:00 — Frame it.** *"A new joiner, their own laptop, their own Claude subscription. Watch how much
I have to explain: nothing."*

**0:20 — The trap.** In the collaborator workspace ask, naming no tool:
> *"What Ropeteam project am I in, and what are its recorded decisions?"*

Watch it call `project_list` first, with no arguments. Point out the folder is called
`collab-workspace` and the project is `ropeteam` — *"before this, it guessed, and a wrong guess
returns another project's context that looks completely plausible."*

**1:00 — The context.** Read one decision aloud — the Ed25519 signing invariant, or that the roster
records touch and not permission. *"That came from my sessions. I didn't type it here."*

**1:30 — Who owns this file.** `who_knows_path` on an API file. Two lists: active in Ropeteam
sessions, and historical git contributors. *"The second list is read from their own clone — Ropeteam
never uploaded it."*

**2:00 — Revoke, with the twist.** Revoke in the Collaborators panel, re-run the same question.
> *"Denied on the next call. And note they're on the same team as me — before this, that alone
> would have kept the project readable. That was a real hole and it's closed."*

**2:40 — Close honestly.** *"What it needs next is depth, and a proper toggle for making a project
discoverable. And I can't yet prove two separate Anthropic subscriptions from one laptop — that
needs a second machine."*

---

*All claims labelled live were executed against the running dogfood stack during implementation.
No 3D Office code was inspected or modified. Where a change reverses a previously-asserted
behaviour, the test was updated with the reasoning recorded in place rather than deleted.*
