# Gitea, the Diff Viewer, and Session Patches — investigation

**Design only. No code changed. Factual claims about Gitea are from official docs (linked at the end).**

---

## A. Recommendation

# OPTIONAL — and not now.

Gitea should be an **optional, read-only provider behind an abstraction**, never
Ropeteam's Git backend, and it should not be the next thing built.

Three findings drive this.

**1. Session patches need no Git infrastructure at all.** The diff comes from
`git diff` in the developer's own working tree — code that is, by definition,
not in *any* server yet. Hosting git cannot produce an uncommitted diff. Gitea
adds nothing to B3.3 and would add a second copy of customer source to defend.

**2. Hosting git contradicts a promise now embedded in the product.** Since the
freshness phase, every `project_context` reply ends with *"Ropeteam stores commit
metadata only; it never uploads or stores source code."* Becoming a Git host
makes that false at a far larger scale than session patches would. The plan
already grades this correctly (C3): *"holding customers' canonical source code, a
categorically larger trust commitment than redacted transcripts."*

**3. The differentiator is not hosting.** The plan's own framing: *"Three layers;
the differentiator is owning the context, not hosting git"*, and *"Nothing in
C1/C2 requires it… Instrument the demand before paying for it."* Nothing found
in this investigation contradicts that.

---

## B. Architecture

### Recommended — Local Git → Ropeteam → Diff Viewer

```
A's machine                    Ropeteam                     B's machine
──────────────────────────────────────────────────────────────────────────
git (local)                    metadata only                git (local)
  ├ commit sha, time, branch ──▶ ROPE_SNAPSHOT ──▶ project_commits
  │                              (no diff text)              │
  └ [patches, if approved] ────▶ encrypted chunks ──────────▶│
                                                             ▼
                                                    DiffDocument (unified)
                                                             │
                                              ┌──────────────┴──────────────┐
                                        Workbench viewer            MCP tool text
```

The diff for a *committed* change is produced by **B's own git**
(`gitShow` against their clone) — already how B3.2 works, already validated.
Ropeteam carries the sha, never the patch.

### If Gitea is ever added — an optional source, not a backend

```
Gitea (customer-hosted or ours)
   │ REST: commit diff / PR diff
   ▼
GitProvider adapter ──▶ DiffDocument ──▶ same viewer
```

Gitea enters as **one more producer of the same `DiffDocument`**, alongside local
git and (if approved) session patches. It never becomes the system of record,
and nothing else in Ropeteam learns it exists.

---

## C. Session patches — infrastructure required

| | **Without Gitea (recommended)** | **With Gitea** |
|---|---|---|
| Diff production | `git diff HEAD -- <session's edited files>` on A's machine | identical — Gitea cannot see uncommitted work |
| Storage | encrypted chunks, transcript pipeline | identical |
| Base context | base sha, already captured | identical |
| B renders it | against B's own clone | identical |
| **Net effect of Gitea** | — | **none** |

**Conclusion: session patches can and should work without Gitea.** The two
decisions are fully independent. The blocking question for B3.3 remains the
privacy ruling in `collab-session-patches-prd.md` §0 — not infrastructure.

The one *real* benefit Gitea could bring is a **canonical base**: today a patch's
base sha may not exist in B's clone if A never pushed. But that is solved far more
cheaply by the freshness signal already shipped (report UNKNOWN and say "pull"),
not by hosting git.

---

## D. Diff Viewer — data model

Today `gitShow` returns **raw patch text** to the renderer (`main.cjs:951`) and
there is **no viewer and no model**. That is the actual gap.

One model, four sources:

```ts
interface DiffDocument {
  source: 'local-commit' | 'session-patch' | 'branch-compare' | 'provider-pr';
  origin: { repoRemote?: string; baseSha?: string; headSha?: string; branch?: string };
  author?: { memberId?: string; name?: string };   // absent when hideFromPeers
  capturedAt?: string;
  files: DiffFile[];
  truncated: boolean;            // honest about caps, never silent
  freshness?: FreshnessVerdict;  // reuse the shipped assessment
}

interface DiffFile {
  path: string; previousPath?: string;             // renames
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'binary';
  added: number; removed: number;
  hunks: DiffHunk[];                               // empty for binary / metadata-only
  overlapsMine?: boolean;                          // ← the Collab-specific signal
}

interface DiffHunk { header: string; lines: { kind: '+'|'-'|' '; text: string }[] }
```

**Capabilities:** side-by-side and unified; per-file collapse with add/remove
counts; **overlap highlighting** against the reader's own edited files (the one
thing a generic diff viewer does not do and Ropeteam uniquely can); "you don't
have this commit — pull" from the freshness verdict; explicit truncation
markers; and binary/rename handled as states rather than failures.

**Where diffs are generated:**

| Source | Generated | Why |
|---|---|---|
| Committed changes | **B's machine** | source never transits Ropeteam; already shipped |
| Session patches | **A's machine** | uncommitted code exists nowhere else |
| Branch compare | **B's machine** | local git already has both refs |
| Provider PR | **provider** | it is already their data; adapter maps to `DiffDocument` |

Ropeteam's server generates **no diffs at all** in the recommended design. That
is a property worth keeping deliberately.

---

## E. Minimal `GitProvider` interface

Only if and when a provider is added. Deliberately tiny — read-only, no writes,
no hosting semantics — and shaped so Bitbucket (already integrated:
`listRepositories`, `listPullRequests`, `listCommits`) satisfies it today.

```ts
interface GitProvider {
  readonly id: 'bitbucket' | 'github' | 'gitea' | 'gitlab';
  listRepositories(accountId: string): Promise<RepoRef[]>;
  listCommits(accountId: string, repo: RepoRef, opts): Promise<CommitMeta[]>;   // metadata only
  listPullRequests(accountId: string, repo: RepoRef): Promise<PullRequestMeta[]>;
  /** OPTIONAL and separately gated — the only method that returns source code. */
  fetchDiff?(accountId: string, repo: RepoRef, ref: DiffRef): Promise<DiffDocument>;
}
```

`fetchDiff` being optional and separately gated is the whole point: a provider
can be useful for linkage without Ropeteam ever pulling source. Gitea's API
supports both halves — the official docs list *"Get a commit's diff or patch"*
and *"Get a pull request diff or patch"*.

---

## F. Build plan

| Phase | What | Why here |
|---|---|---|
| **1** | `DiffDocument` model + Workbench viewer, fed by **local `gitShow`** | Improves a surface that **already ships** (B3.2 is raw text today). Zero new privacy surface. |
| **2** | Overlap highlighting + freshness in the viewer | Uses data already synced; this is the part no generic diff tool can do. |
| **3** | Branch/commit compare, still local | Same renderer, no backend. |
| **4** | **Session patches** — only after the §0 privacy ruling | Becomes a new `DiffDocument` source, not a UI project. |
| **5** | `GitProvider` abstraction, retro-fitted to Bitbucket | Proves the seam on a provider we already have. |
| **6** | Gitea adapter — **only if demand is measured** | The plan's own discipline. |
| **7** | Self-hosted Gitea as a Ropeteam-operated service | Almost certainly never. |

---

## G. Product decision — build the Diff Viewer first

Not session patches, not Gitea.

**Why not session patches first:** their blocker is a privacy ruling, not code,
and they would arrive with nowhere good to render — the viewer would get built
under time pressure, as part of the most sensitive feature.

**Why not Gitea first:** it is the most expensive, least reversible option; it
solves nothing session patches need; it contradicts a shipped promise; and its
own plan entry says to measure demand first.

**Why the viewer:** it is the only item that improves something **shipping today**
(committed-changes diffs are currently unstructured text), it is required by all
four diff sources, it adds **no new data collection and no new authorization**,
and it is the piece every later option depends on. If the privacy ruling lands
against session patches, the viewer is still valuable; if it lands for them, the
hard part is already done.

---

## Licensing and operational appendix

**Gitea — MIT.** Permissive; safe to embed, modify and resell. But governance
sits with **Gitea Ltd**, the for-profit that took the domain and trademark in
Oct 2022, and **Gitea Enterprise is proprietary** — SAML SSO and audit logs, the
two things enterprise buyers ask for first, are behind it. The "free forever"
path may not stay free at the tier we would sell into.

**Forgejo — GPLv3+ since v9.0** (community-governed, Codeberg e.V.). Running it
as a separate network service is fine; **forking or modifying and distributing it
is not, without source disclosure**. For a company intending to sell, MIT is the
lower-risk license — which is the one argument that favours Gitea over Forgejo.

**GitHub / GitLab / Bitbucket** — no hosting burden, and customers are already on
them. Bitbucket is already integrated read-only, which is the honest evidence
that provider *linkage* is the useful part, not provider *hosting*.

**Operational reality:** Gitea is a single Go binary with SQLite/MySQL/PostgreSQL
support and needs git ≥ 2.0 — genuinely easy to *start*. The cost is not
installation, it is what the plan already listed: backups, storage growth, auth
sync with the two-stage JWT, seat coupling, and being the custodian of
customers' canonical source. For a SaaS, that is a new class of liability
acquired to solve a problem we do not currently have.
