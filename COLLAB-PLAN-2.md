# Collab Round 2 — Diff visibility, attribution, three-person proof

**Date:** 20 Aug 2026 · **Baseline:** COLLAB-IMPLEMENTATION-REPORT.md

## 0. Audit corrections (what the fresh inspection changed)

1. **A diff viewer already exists and ships.** `packages/ui/src/diff/` — a full `DiffDocument`
   model (renames, binary, merge commits, truncation, unparsed-line salvage), a parser, a
   `DiffViewer` renderer with overlap highlighting — consumed by the Workbench ContextRail via
   three purely-local IPC calls: `workbench:commits`, `workbench:showCommit` (git show +
   freshness), `workbench:compareRefs` (branch compare). My earlier audit called this "zero code";
   it grepped the wrong directories. **Requirement 1's viewer is largely built** — for the
   Workbench.
2. **WHO/WHEN already rides the server feed.** `ProjectCommitsService.recentCommits` returns
   `memberId, memberName, sessionId, sessionTitle, sha, branch, at` — authorized, nameable-filtered,
   private-session-stripped.
3. **Uncommitted-content sharing has a standing ruling: DEFER** (`collab-session-patches-decision.md`).
   If ever built it requires a NEW grant scope + org knob + per-device opt-in + recipient
   acknowledgement — because the product promise *"Ropeteam stores commit metadata only; it never
   uploads or stores source code"* is shipped in three places. This round **preserves that ruling**:
   uncommitted work is exposed as shape only, and the user's own constraint ("prefer generating
   diffs locally… minimum necessary representation") agrees.

## 1. What is actually missing → the work

| Gap | Fix |
|---|---|
| Terminal Claude has **no changes/diff tool** — the boss-scenario persona can't ask "what changed?" | New MCP tool `project_changes`: change feed (who/what/when, committed vs in-progress) + **local** diff render for a given sha via the reader's own clone. Nothing uploaded. |
| In-progress work invisible outside self-overlap | Server `recentChanges()`: commits + per-member uncommitted **totals** (counts, no paths), workDetail-gated, alongside the ungated commit list. New routes + device twin. |
| No feature-level attribution anywhere | Pure module `work-attribution.ts` + service + routes + MCP tool `work_attribution` + web panel. Evidence: sessions, commits, decisions citations. Grades: **CONFIRMED** (committed evidence / decision citation), **INFERRED** (matched, uncommitted), **UNKNOWN** (say so, never invent). Member view answers "what did X do / what is X doing now". |
| Web UI shows no changes and no ownership | Projects page: Recent changes panel (metadata) + Who-did-what panel. Web has no local git → no hunks there, by design. |
| Only a 2-person live proof | Full three-person matrix live (C = new employee joining later): context transfer, B↔C overlap, revoke B → C unaffected, cross-project denial, privacy checks. One real Claude CLI run as C. Subscription independence stays **UNTESTED** with a reproducible plan. |

## 2. Open-source evaluation (requirement 5) — done, decision: no new dependency

- **Git itself** — already the mechanism: `git-stat.cjs` is the single sanctioned shell-out, diffs
  come from the reader's own clone. This IS the "prefer Git's existing local history" answer.
- **Jujutsu (jj)** — Apache-2.0 ✓, but a complete VCS *binary*, not a library; embedding replaces
  the user's git rather than reading it. Rejected: no material improvement.
- **GitButler** — an app, and its core is under the Functional Source License (non-OSI,
  non-compete). Rejected on both grounds; nothing copied or embedded.
- **nodegit / isomorphic-git** — native-binding or reimplementation of what system git already does
  through the one sanctioned module. Rejected.
- **jsdiff / parse-diff / diff2html** — permissive, but the repo already hand-wrote its parser
  (`packages/ui/src/diff/parse.ts`, 242 lines, zero deps). Rejected: duplicate capability.

## 3. Sequencing

1. `project_changes` — server method/routes → sync/client → MCP tool (local diff via existing
   `gitShow`/`parseNumstatFiles`) → tests (authz, sha validation, no-upload, injection-in-diff,
   truncation, revoked = no local fallback).
2. `work_attribution` — pure module + spec → service/routes/DTO → sync/client → MCP tool → tests
   (grading, ambiguity, authz, workDetail off, private sessions, cross-project).
3. Web panels + api helpers; typecheck/build.
4. Update pins deliberately (5 → 7 tools), own-machine + privacy harness coverage for new paths.
5. Three-person live matrix + one real CLI run as C; write the reproducible plan for what one
   machine cannot prove.
6. Full suites, report.

**Not doing:** uploading uncommitted diffs (standing DEFER), new scopes, new dependencies,
3D Office, unrelated features.
