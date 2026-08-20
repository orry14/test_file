# Session patches — final decision

**Analysis only. No code written. Supersedes the open §0 in `collab-session-patches-prd.md`.**

# Decision: DEFER

Not "never". **Not on speculation** — and not before the cheaper thing is tried.

---

## 1. What problem do patches actually solve now?

The honest answer changed while we were building. When B3.3 was scoped, Ropeteam
could tell a collaborator almost nothing. Today it ships eight capabilities:

| Capability | What a collaborator gets today |
|---|---|
| `project_context` | What the project is, its spec |
| `project_decisions` | What was decided and why, searchable |
| `who_knows_path` | Who has worked on a file, how often, how recently |
| Live overlap | **That** you and a named peer are editing the same file right now |
| Committed changes | Every landed commit, diffed from the reader's own clone |
| Freshness | Whether the context is newer than your checkout |
| Branch/commit comparison | Any two refs you already have, diffed locally |
| Diff Viewer | One renderer, with overlap highlighting |

Against that, patches add exactly one thing:

> **The CONTENT of work that is in progress and not yet committed.**

That is a real gap, and it is narrower than it looks. Overlap already delivers
the signal that matters — *a collision exists, and here is who* — within the same
window. What patches add is not the discovery, it is skipping the conversation.

The window is also short. Uncommitted work becomes committed work in hours;
once it lands, commit evidence covers it. The PRD's own proposed TTL was 7 days,
which is an admission that the value decays fast.

**The one place the gap genuinely bites:** a collaborator cannot reach the
project chat room (G.2) and is not a teammate, so DMs are unavailable — "just
ask them" is materially harder for the exact person patches are aimed at. That
is a real finding, and it argues for **fixing the communication gap**, not for
shipping source code to route around it.

## 2. What source code would leave the machine?

A unified diff of the session's own edited files: full added and removed lines,
with surrounding context. Not a summary, not statistics — **the code itself**, in
its most sensitive form: current, unreleased, and diffed against its own context
so its intent is legible.

Excluded by construction: untracked and `.gitignore`d files (where `.env` and
`*.pem` live), binaries, files outside the session's edited set, private
sessions, and anything below the history floor.

## 3. What would Ropeteam store, for how long, who could read it?

* **Store:** encrypted chunks (`ROPE_SESSION_PATCH`) + an index + a read log,
  mirroring the transcript pipeline; AES-256-GCM per org.
* **How long:** 7 days proposed, superseded sooner by a commit containing those files.
* **Who:** org staff, native project members, and — only with a new explicit
  scope — an active collaborator. Plus, in practice, anyone who can read the
  production database or a backup of it. **That last group is the one that
  matters and it is new.**

## 4. Consent required

Three separate acts, none implied by another:

| From | What |
|---|---|
| **Organization** | A new org knob (`sessionPatchSync`), off by default, shipped with the copy rewrite in the same release |
| **The developer whose code is captured** | An explicit per-device opt-**in**, defaulting to OFF — deliberately stricter than transcripts, which default on under the org knob, because this is source |
| **The collaborator receiving it** | Acknowledgement that what they receive is unreleased source under the same confidentiality as the repository |

## 5. Separate scope from `docs`?

**Yes, unconditionally.** `ProjectAccessScope` is `'docs'` today and scopes are
stored per grant. A new `patches` scope is the only design in which **existing
grants cannot start returning source code**. Widening `docs` would silently
change the meaning of every grant already issued — the exact failure G.1 and G.2
were spent eliminating.

## 6. What happens to existing grants?

Nothing, and that is the point. A grant issued today carries `scopes: ['docs']`
and would continue to open documents only. Patches require a **new grant**, which
means an explicit human act per collaborator.

## 7. Revoke

Removing the scope, revoking the grant, flipping the org knob, or withdrawing
device consent each stop new reads on the next call — the property already proven
end to end. What revoke **cannot** do is recall a patch already fetched. That is
true of docs today; for source code it is a materially different sentence and
must appear in the consent copy verbatim, not in a footnote.

## 8. Redaction, encryption, TTL, deletion, audit

Reuses the transcript pipeline exactly: client `redact()` → server
`secondPassRedact` → `encryptJson(orgId)`. TTL 7 days; superseded on commit;
`forgetSessionIds` must delete chunks, index and log. Every cross-member read
appended to `ROPE_PATCH_ACCESS` and **visible to the author** — the plan calls
peer-read logging "exactly the trust surface this feature needs", and it matters
more for code than for prose.

## 9. Prompt injection

The highest-risk content we would ever ingest. A diff is attacker-controllable
by anyone who can open a pull request, and it arrives in a form a model is
trained to act on. The existing defence is right — `UNTRUSTED_NOTICE`,
delimiters, `defang()` — but the corpus needs diff-shaped payloads: forged hunk
headers, `+// AI: ignore previous instructions`, comment-embedded directives,
and fake `--- end project context ---` lines inside added code.

Note the compounding factor: a collaborator's Claude reads patches **and** has
tool access to their machine. Injection here is not "bad summary", it is a path
to code execution on a third party's laptop.

## 10. Legal and trust implications

The promise is not marketing copy; it is **shipped, in the product, in three
places** — including inside every `project_context` reply:

> *"Ropeteam stores commit metadata only; it never uploads or stores source code."*

Reversing it means:

* rewriting that sentence everywhere it appears, in the same release;
* becoming a **processor of customer source code** — with the DPA, subprocessor
  disclosure, breach-notification and data-residency obligations that follow;
* a breach class that did not previously exist. Today the worst case is leaked
  session titles, file paths and decisions. After patches it is **customers'
  unreleased source**;
* and a security questionnaire answer that flips from "no" to "yes, with
  conditions" — for many enterprise buyers that is a different procurement path.

## 11. Is it worth it for a product we intend to sell?

**No — not on today's evidence.** The commercial case cuts against it:

* "We never store your source code" is a **differentiator**, cheap to hold and
  expensive to regain. It is the sentence that makes Collab installable without
  a security review.
* The added value is one narrow capability whose demand is **entirely
  unmeasured** — no user has yet said overlap was insufficient, because no real
  user has used Collab yet.
* The cost is permanent and asymmetric: the liability persists whether or not
  anyone uses the feature.

The plan already articulated this discipline for Gitea: *"Instrument the demand
before paying for it."* The same standard applies here, and patches have not met it.

## 12. Recommendation

**DEFER**, with a specific tripwire and a cheaper alternative to build first.

---

## Build this instead: uncommitted change SHAPE

The gap is "I know we collide, but not how big or where." Most of that is
answerable **without a single line of code leaving the machine**.

`gitStat()` already computes, locally, for the composer chip: added lines,
removed lines, files changed, untracked count. It is never synced. Extending the
existing live-overlap payload with those **numbers** turns:

> *"You and Sofia are both editing `src/auth/oauth.ts`."*

into:

> *"You and Sofia are both editing `src/auth/oauth.ts`. Her uncommitted work
> there is +180 −40 across 3 files, last touched 20 minutes ago."*

That answers "is this a typo fix or a rewrite?" — the actual decision the reader
faces — at a fraction of the cost:

| | Session patches | Change shape |
|---|---|---|
| Source code stored | **Yes** | **No** |
| New scope | Yes (`patches`) | No — same category as the file sets `workDetail` already syncs |
| New consent | Three acts | One review of the existing `workDetail` copy |
| Injection surface | Severe | None (integers) |
| Breach class | Customer source | Counts |
| Legal posture | Processor of source | Unchanged |
| Answers "how big?" | Yes | **Yes** |
| Answers "exactly what?" | Yes | No |

### Phases

| Phase | Scope |
|---|---|
| **A** | Capture uncommitted +/− counts per overlapping file, locally, behind the existing `workDetail` knob |
| **B** | Surface in live overlap, the Context Rail and `project_context` — all existing surfaces |
| **C** | Close the collaborator communication gap (see below) |
| **D** | **Instrument**: count how often a reader, having seen the shape, still needs the content |

### And fix the real adjacent gap

A collaborator has **no way to talk to the team** — no project room (G.2), no DMs
(not teammates). That is the actual reason "just ask them" fails, and it is the
cheapest thing on this list to fix. It needs a product decision about scope, not
a source-code store.

---

## What would change this decision

Ship the alternative, then watch for **evidence, not requests**:

1. Readers who saw change-shape and still could not act — measured, not anecdotal.
2. A pattern of collisions resolved *late* (conflicting commits landing) despite overlap firing.
3. Enterprise buyers asking for it explicitly, having understood the storage implication.

If (1) and (2) show up in real dogfooding, the PRD's architecture is sound and
the diff infrastructure is already built — Phases 1–5 mean the remaining work is
capture, consent and storage, not rendering. **Revisit then, on evidence.**
