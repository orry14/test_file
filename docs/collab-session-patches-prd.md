# Session patches (B3.3) — design investigation

**Status: DESIGN ONLY. Nothing implemented. One ruling blocks the build.**

Investigated against the current codebase, not from the plan alone. Every
mechanism below names the file it would reuse or change.

---

## 0. The decision that must be approved first

The plan already flags half of it — open decision 4:

> *"Do session diffs fall under the 'code ships in transcripts' ruling (same
> door, same consent), or need their own knob?"*

Investigation surfaced a **second half the plan could not have anticipated**,
because it was created by rulings made after the plan was written (G.1/G.2).

### 0.1 Does Ropeteam store customers' source code? (the promise)

Every Collab phase so far has held one line, and it is now written into the
product in three places:

* the desktop trust panel — *"never your conversations, its chat room, your
  screenshots, or any other project"*;
* `docs/collab-dogfood.md` — *"Commit metadata only… Ropeteam never uploads,
  stores or proxies source code"*;
* and, as of the freshness phase, **inside every `project_context` reply**:
  *"Ropeteam stores commit metadata only; it never uploads or stores source
  code."*

Session patches make that sentence false. Approving them is not a feature
decision, it is a **change to what Ropeteam is** — from a system that holds
metadata about code to one that holds code. The plan itself calls this out for
Gitea (C3) as *"a categorically larger trust commitment than redacted
transcripts"*; a patch is a smaller volume of the same category.

**Note the asymmetry with transcripts.** A transcript is a conversation that
happens to quote code. A patch IS the code, in the form most useful to a
competitor and most damaging in a breach: current, un-shipped, and diffed
against its own context. "We already sync transcripts" is a real argument, but
it is not the same argument.

### 0.2 Which visibility axis governs a patch? (the architecture)

This is the finding that changes the shape of the build.

Transcripts are gated on **member visibility**: `getSessionTranscript` →
`getMemberSnapshot` → *"You can only view people you share a team with"*
(`ropeteam.service.ts:2636`, via `listTeammateIds`). Collab grants are
deliberately a **different axis** — G.1 and G.2 established that a grant opens
one project's docs and touches `listTeammateIds` not at all.

So a patch cannot simply "reuse the transcript door":

| If patches use… | Then… |
|---|---|
| the **member** axis (transcript door) | a Collab collaborator sees **nothing** — they are not a teammate. B3.3 delivers zero value to the feature it was designed for. |
| the **project** axis (Collab grant) | a grant whose only scope is `docs` starts carrying **source code**, silently widening what every existing grant means. |

Neither is acceptable as-is. The design below assumes the resolution is a
**third option — a new explicit scope** — but that is the owner's call, and it
is the reason this document stops before implementation.

**Recommended ruling:** patches are their own knob (org-level
`sessionPatchSync`), their own per-device consent, and their own grant scope
(`patches`), never implied by `docs`. Rationale: it keeps every existing
promise true for every existing grant, and makes the new promise opt-in at
three independent levels.

---

## 1. What is captured

**From an active Claude session, at idle: a scoped `git diff`, never the whole
working tree.**

The scope is the intersection of two sets Ropeteam already has:

1. the repository root for the session's `cwd` (`dataReader.repoRootOf`);
2. **the files that session actually edited** — `SessionSummary.files.edited`,
   already synced under `workDetail`.

`git diff HEAD -- <session's edited files>` — nothing else. This directly
answers Q5 (unrelated local changes): a developer's working tree routinely
holds work for three tickets, a debug hack and a local config edit. Only what
this session touched is eligible, and the stoplist that already governs overlap
(`work-overlap.ts` — lockfiles, `node_modules`, `dist`, `.min.js`, `.map`)
applies again.

**Excluded by construction:**

* **untracked files** — `git diff HEAD` omits them, and that is deliberate:
  untracked is where `.env`, `*.pem`, scratch dumps and credentials live;
* **anything `.gitignore`d**, for the same reason;
* **binary blobs** — numstat reports `-`; capture path only, no content;
* **private sessions** (`privateSessionIds`), below-floor sessions, and
  non-`main` agent kinds — the same three filters `buildTranscriptBatch` applies.

## 2. Representation

**A unified diff, redacted, capped, chunked and encrypted — the transcript
pipeline's exact shape**, because it already solves every one of these problems
and a second mechanism would drift.

Per file: path, added/removed counts, and the hunk text. Per patch: the base
commit sha (so the reader can reproduce the context locally), the branch, and
the repo's normalized remote — all three already flow through `git-stat.cjs`.

**Why not "file metadata only":** that already exists — live overlap gives
"you're both in `src/auth/oauth.ts` today". B3.3 exists precisely because
metadata is not enough to know *what* A is changing. If the ruling in §0 lands
on "no source code", the honest outcome is **not to build B3.3**, rather than to
build a metadata version that duplicates layer 1.

## 3. Storage model

Mirrors transcripts exactly — no new pattern:

| Doc type | Purpose |
|---|---|
| `ROPE_SESSION_PATCH` | one encrypted chunk of a session's diff (`encryptJson(orgId, …)`, AES-256-GCM per org, `transcript-crypto.ts`) |
| `ROPE_SESSION_PATCH_INDEX` | per-session bookkeeping: base sha, files, chunk count, bytes omitted, capturedAt |
| `ROPE_PATCH_ACCESS` | **who opened whose patch** — the member-visible audit twin of `ROPE_TRANSCRIPT_ACCESS` |

All three tenant-scoped (**not** in `GLOBAL_DOC_TYPES`). Server-side
`secondPassRedact` runs before storage, as transcripts do.

`ROPE_PATCH_ACCESS` is not optional. The plan names peer-read logging as *"exactly
the trust surface this feature needs"*, and it matters more for code than for prose.

## 4. Authorization model

Assuming the recommended ruling (§0.2), reads require **all** of:

1. org `sessionPatchSync` = true;
2. the author's device did not opt out (`patchOptOut`), and consent postdates capture;
3. the session is visible to the reader by **one** of:
   * the existing member axis (teammate / staff), **or**
   * an **active project grant carrying the new `patches` scope**;
4. the session is not private, not retracted, not below the history floor;
5. `workDetail` on (patches are strictly more than file sets).

`hideFromPeers` suppresses the author's **name** at the naming layer
(`nameableFilter`), exactly as it does for overlaps — the patch may still be
visible as "a collaborator on this project", never attributed.

Scopes remain per-grant and immutable at issue time (`ProjectAccessService.DEFAULT_SCOPES`),
so **existing grants can never start returning patches** — a grant issued today
cannot open a scope invented tomorrow. That property is why `patches` must be a
separate scope rather than a widening of `docs`.

## 5. Data flow

```
A's machine                          Ropeteam                    B's machine
─────────────────────────────────────────────────────────────────────────────
session goes idle (15 min)
  ├ gates: org knob → device consent → private → floor → workDetail
  ├ scope: git diff HEAD -- <session's edited files>
  ├ redact() first pass, cap, chunk
  └ device-signed envelope ──────────▶ secondPassRedact
                                       encryptJson(orgId)
                                       ROPE_SESSION_PATCH(+INDEX)
                                                  │
                                       door: §4 ──┴──▶ MCP project_work_in_progress
                                       log ROPE_PATCH_ACCESS      (B's own Claude)
```

## 6. MCP / API changes

**One new MCP tool** — not three:

`project_work_in_progress(projectKey, path?)` → for each active session with a
patch: author (subject to `hideFromPeers`), age, base sha, files, and the diff
hunks, wrapped in the existing `UNTRUSTED_NOTICE` / `BEGIN`/`END` framing.

Existing tools stay untouched. `project_context` gains one line: *"N
collaborators have uncommitted work in this project — call
project_work_in_progress."*

API: one device-signed route (`/project-patches-device`) and its JWT twin, per
the cross-cutting invariant. Reuses `ProjectFileContextService` for the gate.

## 7. Workbench UX

The plan's split pane: **left = my tree, right = their latest session's patch,
overlap files flagged**. Rendered from the same data the MCP tool returns, in
the existing Context Rail's idiom.

Consent UX before anything is captured:

* org admin turns on `sessionPatchSync` — copy rewrite ships in the same release
  (About page, homepage trust section, FAQ — the cross-cutting invariant);
* each member sees a **one-time explicit consent card** naming exactly what
  leaves the machine, defaulting to **off** — deliberately stricter than
  transcripts, which default on under the org knob, because this is source code;
* a persistent, per-session indicator that a patch was shared, with a one-click
  **retract**.

## 8. Threat model

| Threat | Mitigation |
|---|---|
| Secrets in a diff | client `redact()` → server `secondPassRedact`; untracked and ignored files never captured |
| Unrelated work leaking | scoped to the session's own edited files, plus stoplist |
| **Prompt injection inside source** | Highest-risk surface yet: a diff is attacker-controllable by anyone who can open a PR. Existing defence is the right one — `UNTRUSTED_NOTICE`, delimiters, `defang()`, and the injection corpus extended with **diff-shaped** payloads (fake hunk headers, `+// AI: ignore previous instructions`, comment-embedded directives) |
| Reader exfiltration | patches are read-only through the MCP; every cross-member read is logged and member-visible |
| Wrong-repo / stale application | patches carry their base sha; the freshness gate already built refuses a verdict when the origin does not match |
| Breach blast radius | per-org AES-256-GCM at rest; short TTL (§9) bounds the window |

**What must NEVER leave A's machine (Q14):** untracked and ignored files;
anything outside the session's edited set; private sessions; credentials in any
form; the working tree of a project without a grant; and A's local branch names
beyond the one the patch is on.

## 9. Expiry, retraction, failure

* **TTL:** patches expire on a short clock — **7 days** proposed, far shorter
  than the transcript's ~90 — because an uncommitted diff is only interesting
  while it is uncommitted. Once the work lands, commit evidence (layer 2) covers it.
* **Supersede on commit:** when a commit containing those files is synced, the
  patch is dead by definition; delete rather than keep.
* **Session end:** capture stops; the last patch ages out on the TTL.
* **Retraction:** `forgetSessionIds` must delete patch chunks, index and the
  work itself — a cross-cutting invariant, and the loudest one here.
* **Revocation:** removing the `patches` scope, revoking the grant, the org knob
  or the device consent each stop new reads on the next call. **What cannot be
  recalled is what a reader already fetched** — true of docs today, materially
  worse for code, and it must be said in the consent copy.

## 10. Performance and cost

Capture is one `git diff` at idle, bounded like transcripts: ~64 KB per session
patch, 256 KB per post, newest-first, drained across ticks. Storage is small
against transcripts and self-limiting under the TTL. Read is a point read plus
decrypt; the context-read rate limit (60/min) already covers the new route.
No model runs — the diff is rendered, never summarised, so there is no token cost.

## 11. Open product decisions

1. **§0.1 — does Ropeteam store source code at all?** Blocks everything.
2. **§0.2 — which axis, and is `patches` a new scope?** Blocks the design.
3. Does a `patches` grant imply transcript access? (Recommend **no** — keep G.2's separation.)
4. Consent default: off (recommended) or on-under-the-org-knob like transcripts?
5. TTL: 7 days, or tie purely to "superseded by a commit"?
6. May a manager read patches for members they manage, outside any project grant?
7. Does the web app get a patch viewer, or Workbench only?

## 12. Phased plan

| Phase | Scope |
|---|---|
| **P0** | The §0 ruling + copy rewrite drafted. No code. |
| **P1** | Capture behind a dead flag: scoping, redaction, caps, chunking. Unit tests only, nothing leaves the machine. |
| **P2** | Storage + doc types + retraction + TTL + `ROPE_PATCH_ACCESS`. |
| **P3** | The `patches` scope, the door, the device-signed route + JWT twin. |
| **P4** | MCP tool + diff-shaped injection corpus. |
| **P5** | Consent UX + copy rewrite shipped. **Gate: nothing captures before this lands.** |
| **P6** | Workbench split pane. |
| **P7** | Validation on real Postgres with two real identities, as every prior phase. |

## 13. MVP vs later

**MVP:** one project, one active session per member, text diffs of the session's
own edited files, MCP retrieval, consent + retraction + TTL, logged reads.

**Later:** the Workbench split pane (P6 — the MCP surface is where the value was
proven); multi-session per member; binary/rename handling; conflict prediction
beyond "you both touched this file"; the web viewer.

**Explicitly not in scope:** transcripts, chat access, grant expiry, and any
widening of `listTeammateIds`.
