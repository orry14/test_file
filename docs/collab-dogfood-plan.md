# Collab internal dogfood plan

**No code changes. Every metric named here is one the current build actually exposes.**

Scope: 2–5 developers, one org, real projects, real work, 2–3 weeks.
Not in scope: C1/C2, session patches, Gitea, Git providers.

---

## 1. Enable for exactly one org

As an admin **holding a token scoped to that org** (switch org first — the route
acts on the *current* org, so a wrong-org token silently enables the wrong tenant):

```bash
curl -X PATCH https://<api>/api/orgs/current \
  -H "authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"collabMcp": true, "workDetail": true}'
```

* `collabMcp` — the MCP surface (`project_context`, `project_decisions`, `who_knows_path`).
* `workDetail` — required for file history, live overlap and **change shape**.

**Do NOT set `transcriptSync`.** It implies `workDetail` and additionally turns on
conversation sync, which is not part of this trial.

**Verify it landed on one org only:**

```bash
curl -s https://<api>/api/orgs/current -H "authorization: Bearer $ADMIN_TOKEN" | grep -o '"collabMcp":[a-z]*'
```

Repeat with a token from a second org and confirm it is absent or `false`.

## 2. What testers do

**Everyone, once:** sign in to the Ropeteam desktop app so the device enrols.

**In Workbench** — nothing to install. The Context Rail shows Project, Decisions,
Collaborators, File and Committed changes, plus the live-overlap banner with
change shape and the C0 handoff line.

**In their own terminal / VS Code Claude** — one command:

```bash
node <app>/electron/mcp-stdio.cjs --check     # enrolled? Collab on? what is served?
claude mcp add ropeteam -- node <app>/electron/mcp-stdio.cjs
```

**Grants.** At least one pair should work as owner + collaborator on a project
neither of them natively shares, so the grant path is exercised:

```bash
# a project member invites; THEY accept — an invite alone grants nothing
POST /api/ropeteam/project-access/invite   {projectKey, memberId}
POST /api/ropeteam/project-access/respond  {projectKey, accept: true}
```

**Order matters:** invite *before* the collaborator syncs work to that project.
Someone who works there first becomes a native member and `invite()` correctly
refuses — a real behaviour, and a confusing way to start a trial.

**Ask testers to do their normal work.** The only artificial instruction: at
least two people should spend part of a day in the same file, so overlap and
change shape have something to report.

## 3. What to monitor

`GET /health/collab` (outside the `/api` prefix). Three blocks:

**`overlap`** — the Phase D evidence:
`served`, `empty`, `pairs`, `files`, `filesWithShape`, `shapeCoverage`,
`distinct`, `repeated`, `maxRepeats`, `followedUp`.

**`routes`** — per route: `count`, `denied`, `failed`, `p50`, `p95`, `p99`, for
`doc-cached`, `overlaps`, `overlaps-device`, `project-commits`,
`project-commits-device`, `who-knows`, `who-knows-device`.

> Note a real limitation: `project_context` and `project_decisions` **both** go
> through `doc-cached`, so the metrics cannot tell them apart. Do not try to
> infer which tool was used from route counts.

**`thresholds`** and, when breached, **`alerts`** — denial ratio ≥ 40% (floor 20
samples), failure ratio ≥ 10%, p99 > 2500ms, ≥ 5 seq conflicts / 15 min. Breaches
also appear in the process log as `COLLAB ALERT …` / `COLLAB ALERT CLEARED …`,
so no scraper is required to notice one.

## 4. Capture cadence

The counters are **in-process and reset on restart**, and the collision tracker
uses a salt minted at process start — so a deploy zeroes the series.

* **Daily**, same time, capture the whole `/health/collab` payload to a file.
* **Immediately before and after any API deploy**, capture again and note the restart.
* Treat each uninterrupted run as one series; do not add across restarts.

Nothing else needs collecting. There is no historical store for these counters
by design.

## 5. Questions to ask testers

Deliberately open, and deliberately **not** about diffs or messaging — asking
"would you like to see their code?" manufactures the demand we are trying to measure.

**Weekly, per tester:**

1. What did Ropeteam tell you this week that you did not already know?
2. Was there a moment you wanted to know something about the project and could not find it? What was it?
3. When you saw that someone else was in a file you were editing — what did you do next? (If nothing: why not?)
4. Did anything Ropeteam showed you turn out to be wrong or out of date?
5. What did you stop doing because Ropeteam did it for you?
6. Was there anything you saw that you felt you should not have?

**At the end:**

7. If Collab disappeared tomorrow, what would you miss first?
8. What would you have to go and ask a person for?

Record answers verbatim. Question 3 is the one that bears on C1/C2, and question 8
is the one that bears on session patches — but neither should be *prompted*.

## 6. What counts as useful evidence

**Useful:** a specific incident with a date and a file. "Tuesday, I saw Raj was
+300 in the auth guard, so I waited and rebased." "I read the decision log and
stopped myself widening `listTeammateIds`."

**Not useful:** "it seems handy", satisfaction scores, or feature requests
volunteered without an incident behind them. A request is a hypothesis; an
incident is data.

**Also useful, and easy to miss:** the absence of an event. If overlap fired ten
times and nobody ever acted, that is a finding.

## 7. Reading the three ratios

**`shapeCoverage` (filesWithShape / files) — the precondition.**
Below ~60%, the change-shape question has *not actually been asked*, and the
other two ratios are not interpretable. Low coverage usually means testers
commit promptly (nothing uncommitted to measure) or work outside the recency
window — both worth knowing before concluding anything.

**`repeated / distinct` — did seeing it change anything?**
High means the same two people keep landing in the same file. That is the
signature of a collision that was seen and not resolved.

**`followedUp / served` — did anyone act?**
`followedUp` counts a `who_knows_path` lookup within 15 minutes of seeing an
overlap: the closest thing to a coordination action the product offers. Low means
readers saw the overlap and did not even look up who to ask.

Read them **together**, because either alone misleads:

| repeated/distinct | followedUp/served | Reading |
|---|---|---|
| low | any | Overlap is working, or collisions are rare. Nothing to build. |
| high | **high** | People *are* coordinating and colliding anyway → a work-allocation problem, not a communication one. **C1 would not fix it.** |
| high | **low** | Seen, not acted on → the handoff is too weak. **This is the C1 case.** |

## 8. Evidence that would justify C1/C2

**All three**, after a run where `shapeCoverage` ≥ ~60%:

1. `repeated / distinct` > ~30%;
2. `followedUp / served` < ~20%;
3. at least two **narrated incidents** where a tester saw an overlap, wanted to
   reach the person, and had no route.

Numbers alone are not enough — the third condition is what distinguishes "nobody
needed to talk" from "somebody needed to and couldn't". Start at **C0's stronger
form** (a better handoff) before C1; C2 only if C1 ships and requests go unanswered.

## 9. Separately — evidence that would reopen session patches

A different and higher bar, deliberately:

1. `shapeCoverage` ≥ ~60% — shape was genuinely available, so it was actually tried;
2. incidents where a tester **saw the shape and still could not decide** — "I knew
   she was +180 but I could not tell whether it touched my function";
3. that pattern from **more than one** tester, more than once;
4. and the person asking understands that it makes Ropeteam a store of their
   source code.

Feature requests do not count. "It would be nice to see the diff" is a
hypothesis; "I waited two days because I could not tell what she was changing" is
evidence. Absent (2) and (3), patches stay deferred.

## 10. Security and privacy checks during the trial

Run these at the start, at the midpoint, and before deciding anything:

| Check | How |
|---|---|
| No source in the database | `SELECT count(*) FROM documents WHERE doc::text LIKE '%diff --git%' OR doc::text LIKE '%@@ -%'` → **0** |
| No absolute paths stored | scan `rope_snapshot` session file sets for a leading `/` → **0** |
| Chat still shut to collaborators | a collaborator opens `channel:project:<org>:<key>` → **403** |
| Revoke lands | revoke, then the collaborator's next tool call → refused |
| Ungranted project | a project they were never granted → refused |
| Telemetry carries no identity | `/health/collab` `overlap` block → integers only |
| Untracked never named | ask a tester to keep a `.env`; confirm it is counted, never listed |
| Pre-existing rows | `node tools/audit-collab-chat-rows.mjs` (read-only) |

Also **read the trust copy with a tester present** — the Settings panel now says
work-detail includes "how many lines you added and removed… That is a line count,
never the lines." If any tester is surprised by that sentence, the copy has
failed and that is a finding in itself.

## 11. Rollback

**Ordered from least to most disruptive.** All are reversible; none delete data.

1. **Turn Collab off for the org** — the MCP surface disappears on every machine
   at the next config fetch, replaced by the self-describing `ropeteam_status`
   tool. Grants persist and open nothing.
   ```bash
   curl -X PATCH https://<api>/api/orgs/current -H "authorization: Bearer $ADMIN_TOKEN" \
     -H 'content-type: application/json' -d '{"collabMcp": false}'
   ```
2. **Revoke a specific grant** — `POST /api/ropeteam/project-access/revoke`, effective
   on that person's next request.
3. **Turn off file-detail sharing** — `{"workDetail": false}` stops file sets,
   overlap and change shape at source.
4. **Silence alert noise without changing behaviour** — `ROPETEAM_COLLAB_ALERTS=false`.
5. **Individual tester opt-out** — they remove the MCP server
   (`claude mcp remove ropeteam`) and/or sign out of the desktop app.

There is no migration to undo and no data to clean up. If a tester wants their
work removed, the existing retraction path (`forgetSessionIds`) applies as it
always has.

---

**Unchanged throughout:** Ropeteam stores commit metadata and change *sizes*,
never source code, never diffs, and no user-authored message between members.
