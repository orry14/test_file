# Ropeteam — working notes

Read this first. It is the handoff for anyone (human or agent) picking the work up
cold.

## The three repos

| Repo | What | Deploy |
|---|---|---|
| `ropeteam-api` | NestJS 11, ESM (`.js` import suffixes), pnpm, Postgres | Railway, `railway up --service api --detach` **from `app/`** (manual — the GitHub link is broken) |
| `ropeteam-ui` | React 18 + Vite + Tailwind v4. `app/` = the web app, `home/` = the marketing site | Vercel, two projects: root dir `app` → app.ropeteam.ai, root dir `home` → www.ropeteam.ai |
| `ropeteam-app` | Electron desktop: `electron/*.cjs` main process, `src/*.jsx` renderer | `npm run package` → a universal .dmg |

Verify commands: API `pnpm check:all && pnpm test` (432 tests). Web `pnpm build`
(tsc runs as part of it). Desktop `npx vite build` plus `node --check` on every
`.cjs`, and `npm run test:cli` / `test:signals`.

## The user's hard rules

1. No verbose comments — write like a human dev.
2. No verbose commit messages, never multi-line.
3. Never add co-authored-by.
4. Never put ticket numbers in code or comments.
5. Never write TODO / FIXME / XXX / HACK / WIP / TBD / TEMP / DEBUG / LOG in code.
6. Commit prefixes: `feat: fix: chore: refactor: test: docs: style: ci: perf: build: merge: revert:`

## How this product works

An independent product and company. Napster's relationship to it is exactly
two things: their team is a CLIENT running the product in production, and we
consume their avatar API as a VENDOR for the check-in call. Nothing else —
not a parent, not an owner, and no relation to Napster's separate "napps"
product. Keep client names and client project codenames out of code,
comments, fixtures and shared docs; the ops notes below reference the live
client deployment only where a runbook needs it. A desktop app follows
each member's Claude Code work, a voice check-in replaces the standup, and
managers get one live picture.

**The load-bearing architectural fact: there is no shared Anthropic key.** Every
model call runs on the machine of whoever benefits from it, through their own
`claude` CLI on their own subscription:

- **Member work reports + progress stories** — that member's machine, with a
  server-side fallback when `ROPETEAM_STORY_API_KEY` is set (added late: stories
  had this from the start, reports did not, which is why a story could appear
  while the report above it stayed empty).
- **Team digest + 1:1 prep** — any manager/admin machine that is running. Falls
  back to the server only if `ROPETEAM_STORY_API_KEY` is set.
- **Insights, deltas, clear-time, scoping, the one-pager** — pure server-side
  arithmetic. No model at all. Recomputed on every read so they are never stale.

`electron/claude-cli.cjs` is the only route to a model on the desktop. It strips
`ANTHROPIC_API_KEY` and friends from the child env (forcing the subscription) and
runs in a scratch cwd that `dataReader.cjs` excludes, so summarising work never
inflates the member's own metrics.

### Tenancy — fails closed

`AsyncLocalStorage` org scope; `currentOrgId()` **throws** when unscoped. The org
filter is injected inside `PostgresBaseRepository`, so ~46 call sites became
tenant-safe with no edits. `queryDocsAcrossOrgs(reason, …)` is the only sanctioned
cross-tenant read (2 call sites). Tests that touch org-scoped storage must wrap in
`runInOrg` — see the `inOrg` helper in `report.service.spec.ts`.

Two-stage JWT: identity token (`typ:'idn'`, no org, physically cannot read tenant
data) → org token (`typ:'org'` with `org`/`role`/`tv`). Device routes are a
parallel door: `@Public()` + `@UseGuards(DeviceSignatureGuard)` + `@RopeSync()`.

### The history floor — read this before touching it

`ROPETEAM_HISTORY_FROM` (currently `2026-07-23`) means *nothing whose activity
ended before this date is stored or shown*. Enforced in three places:

1. desktop clips before sending (`buildSessionSummaries` / `buildCheckins`),
2. ingest drops older data **and prunes what is already stored**, so moving the
   date forward cleans up retroactively on the next sync,
3. **reads clip too** — a member who closed their laptop still disappears from
   everyone's dashboard immediately.

Two traps, both already fixed, both easy to reintroduce:

- **Clip on LAST activity, never first.** Claude Code sessions routinely span
  weeks. Keying on `startedAt` dropped a session opened in May that was still
  being worked in July — taking all its recent work with it and starving the
  report generator. Pinned by a test.
- **Bucketed trail points get a 24h grace.** Their keys are the member's LOCAL
  bucket start, so an IST day begins 05:30 before UTC: 23 July IST is stamped
  `2026-07-22T18:30Z` and a naive compare deletes day one for the whole team.

### Teammates see each other — the rope runs sideways, not just up

A plain member used to see exactly one card: their own. Everything else was
manager-only, which made the product feel like reporting — the accusation the
Trust page exists to answer. Read scope is now **everyone you share a team
with**, and the payload is the same summarised one a manager gets: titles, AI
summaries, projects, totals. Expanded conversations are a separate, tighter
door — org transcript sync on, team + project co-members only, secrets redacted
at source, encrypted at rest.

`TeamsService.listTeammateIds(userId)` is the single function; all three read
doors go through it (`getTeamSnapshot`, `getMemberSnapshot` — which also gates
report and story — and `getMembersListForDevice`). Managers keep the wider
`listManagedBy`; admins bypass both. One function so the doors cannot drift,
same reasoning as `orgs/seats.ts`.

Two things hold the line, and both are load-bearing:

**A reporting line is mutual.** The read scope is three things unioned:
everyone in your teams, your whole subtree DOWN, and your own chain UP
(`listAncestorIds`). Your line only — a sibling's manager is not yours, and a
cousin is reached through a shared team or not at all.

The upward half was added deliberately on 2026-08-04, reversing a spec that
pinned the opposite. Without it the asymmetry fell out of team structure rather
than a decision: a manager on a different team from their report kept watching
that report while the report could see nothing of them. One-way sight up the
chain is the exact shape the Trust page denies, and it contradicts the rope
thesis — the lead is precisely whose route others should follow.

`hideFromPeers` is asymmetric on purpose: it WINS going up (someone senior who
hides disappears from the people below) and LOSES going down (a lead still sees
a report who hid, because the job requires it). Protection points up,
responsibility points down.

- **Reading sideways never becomes writing sideways.** Every write still goes
  through `adminOpForDevice`, which refuses a non-admin. A spec pins that a
  plain member with a visible teammate is still refused role-set, user-remove,
  user-invite and roster-import.
- **No leaderboard for peers.** Metric sorts (`tokens`, `spend`, `busiest`)
  are manager-only on BOTH clients; everyone else gets name and recency, and a
  stored metric selection falls back rather than silently ordering the grid by
  a hidden ranking. A peer-facing list ordered by a metric is a scoreboard
  however it is labelled — the same defeated-by-arithmetic failure the chart
  baselines avoid.

**Sensitivity is a property of the WORK, not of someone's level.** The first
proposal here was "your reports cannot see you". It was rejected on three
counts: it contradicts the rope thesis (the lead is precisely whose route
others should follow), "I can be seen but I cannot see" is the exact shape
people call surveillance, and level is a bad proxy — a junior on incident
response has more sensitive work than a manager doing sprint planning. It also
failed on the live org chart: Edo is a root with ONE report, so the rule would
have hidden him from 1 person out of 38.

`User.hideFromPeers` answers it instead. Teammates stop seeing that person;
their own manager and org admins still do. Set by an admin through the
`user-hide-set` device op or the eye toggle on the desktop roster. For
one-off sensitive work the per-session private toggle already existed and is
still the better tool — this flag is for people whose work is categorically
sensitive.

`MANAGER_PAGES` on the desktop no longer contains `team`, and the web sidebar
already offered Team analytics to anyone on a team — the API was the limiter.

The copy had to move in the same change, or it would have become a stale
promise: the desktop feed note said "your manager sees…", and the homepage
trust section and FAQ both said a lead was the only reader. All three now say
teammates.

## What a manager can and cannot see

Verified against live data. A manager receives exactly these fields about someone
else's session: `title, tokens, costUsd, endedAt, private, project, subTasks,
sessionId, startedAt, shot`. No prompts, no transcript. `description` only ever
carries an AI-written summary (`safeDescription` returns `aiSummary` or nothing);
`safeTitle` refuses the raw-prompt fallback. `shot` is a build screenshot — a
downscaled JPEG of the app that was BUILT (capture.cjs only ever grabs a window
whose title matches the project), never the member's screen at large. It rides
the session, so private exclusion and retraction delete it with the row; the
report and story UIs join on it via `evidence.sessionIds` at render, so the
stored report artifact stays text.

**Where the bytes live.** With the four `R2_*` vars set, ingest uploads to a
PRIVATE Cloudflare R2 bucket and the snapshot keeps only a key; reads mint a
15-minute presigned URL, and only after the caller has passed the same
visibility check that gates the rest of that member's data — so the image is
exactly as reachable as the report it sits in. No public r2.dev URL, no custom
domain, nothing readable without a signature. Unset, shots stay inline as
base64 on the row (local dev, and what the first release shipped) — `ShotStrip`
reads `url ?? dataUrl` on both surfaces, so neither client cares which. Objects
are deleted wherever a session leaves the snapshot (retraction, history floor,
ageing past `MAX_SESSIONS_KEPT`), which is the one place an orphan could be
created. The team-wide read strips session shots entirely and signs only
`lastShot` — that payload loads every member, and it renders no strip.

**Full-detail sharing is retired.** `ROPETEAM_SHARE_FULL_DETAIL` and the
raw-label branches it unlocked in `safeDescription`/`safeSubtaskSummary` are
gone — stripped-then-redacted first prompts were strictly superseded by the
transcript plan (docs/transcripts-kickoff.md). Its successors are two org knobs
ON THE ORG RECORD, not env: `workDetail` (Tier 1½ — repo-relative paths and
per-session file sets) and `transcriptSync` (Tier 2 — conversations, secrets
redacted, implies workDetail), both written via PATCH /api/orgs/current and
served to devices through /companion-config. transcriptSync only enables the
capability: the per-device consent gate ships with transcript sync itself.
`electron/redact.cjs` (19 tests — vendor keys, JWTs, bearer headers, key=value
secrets, URL userinfo, PEM blocks, high-entropy tokens) stays: it is the secret
pass the transcript pipeline extends. If the Railway env still carries
`ROPETEAM_SHARE_FULL_DETAIL`, it is dead — delete it on the next deploy pass.

The promise copy was rewritten for the transcript pivot in all three places that
used to contradict it: the desktop About page
(`apps/desktop/app/src/components/Home.tsx:379` — now "Your secrets never leave",
formerly "Raw transcripts and prompts physically never leave this machine",
ORIGINAL project copy present in the initial commit), the web homepage trust
section, and the homepage FAQ answer to "Is this surveillance?". The promise now
reads: secrets never leave the machine, conversations sync encrypted into the org
where transcript sync is on, private sessions don't sync at all. A stale promise
left in place is worse than never having made it.

The desktop's own Feed shows the member their full local history, and the "My
feed" tab now says on screen exactly what syncs and what never does (the note in
`apps/desktop/app/src/App.tsx`): conversations follow the org transcript setting,
private sessions never sync, pre-consent history is never uploaded. A member who
cannot tell what is shared will not trust the product however correct the code is.

## The report layer

`WorkItem` / `WorkReport` / `TeamDigest` in `ropeteam.types.ts`. Prompts live only
in `report-llm.client.ts` so device and server produce identical shapes.
`report.service.ts` normalizes every model payload as untrusted (clamped,
truncated). `insights.ts` is pure functions + 48 tests — that is where the
detectors live.

Design rules that are structural, not policy:

- Scores describe **work items, never people**. No per-person aggregate exists in
  any type; the member list cannot be sorted by a metric.
- **Cost never appears beside a name** — only beside the work it bought. (I broke
  this once in the team feed and had to remove it.)
- A score cannot be stored without its `rationale`.
- The digest **re-scores every item in one pass**, because member reports come
  from different machines with no shared calibration.
- Arithmetic is computed server-side, never asked of the model.
- Deliberate non-goals: no wellbeing/burnout inference from activity, no
  after-hours or presence signals, no hourly granularity on a manager view.

## The work report is a timeline, and the money in it is measured

The report is read top to bottom as a day spine, not a ranked list of merged
items. `day-spine.ts` builds the skeleton — one block per session, on the local
day of its **LAST** activity (same rule as the history floor: sessions span
weeks) — and the model only writes prose into it. Ids, days, bands, projects and
every number are the server's.

- **Bands are coarse and clamped.** morning / midday / afternoon, and there is
  deliberately **no evening or night** — work outside 08:00-18:00 clamps inward,
  because an after-hours label is a presence signal and that is a hard non-goal.
  A test holds the clamp.
- **Day effort comes from `dailyTrail`, never from summing blocks.** A session
  spanning three days carries one token total that cannot be split, so summing
  would count it three times. There is now NO fallback: a day the trail does not
  cover reports nothing. The old `?? blocks.reduce(...)` fallback was the very
  triple-count this rule forbids, and it printed **1345.9M tok** on a single day.
- **A CONTINUED block states no token figure at all.** `tokens.total` is the
  session's whole life, and these run for months — one measured session opened
  **7 Apr**, was still touched **28 Jul**, and carried **4.3B** tokens into a
  July block. Beside a morning that reads as that morning's work. We hold no
  per-day split (sub-tasks carry no timestamps), so a spanning block reports
  `since` instead — "continued since 7 Apr" — and no number. 8 of one member's
  20 sessions span more than a day, so this is the common case, not the edge.
  The prompt also warns that a continued block's evidence covers the WHOLE
  session: it must say where the work stands, never narrate April on a Tuesday.
  **The real fix needs the desktop to send per-day (or per-sitting) token and
  sub-task timestamps** — until then the server genuinely cannot attribute a
  spanning session's work to a day, and saying nothing is the honest answer.
- **`evidence.costUsd` used to come from the MODEL.** It fed spend-by-impact,
  the churn detector and the scoping reference, so every money figure a manager
  read was a guess. It is summed from the cited sessions now, and the model is
  shown no dollar figure at all. Third instance of the same bug class after the
  project name and item ownership — if the server knows a fact, the server says it.
- **`significance()` no longer weights by cost**, so spend does not silently
  decide which sessions the model is even shown.
- **Chart baselines are TEAM-POOLED** (p10/p50/mean/p90 over every visible
  member's daily values, suppressed under 5 values or fewer than 2 members).
  Implementations must agree: api `day-spine.ts`, web `data/effortBaseline.ts`,
  desktop `MemberAnalytics.jsx` and `App.jsx`.

  **This reverses an earlier rule, deliberately — do not "fix" it back.** The
  lines were the subject's own trailing 90 days precisely so a band pooled from
  colleagues could not let a reader rank someone by eye, without any per-person
  aggregate ever being stored. Edo asked for team averages twice; the objection
  was put to him and he reaffirmed, so this is a product decision, not an
  oversight. The cost is real and worth naming: a team median on every member's
  page is a comparison, so the "no leaderboards" promise now rests entirely on
  the UI refusing to SORT people by a metric (manager-only) rather than on the
  numbers being incomparable. If that sort gate is ever loosened for peers, the
  two together become a ranking.

  The mitigation that must not be dropped: the lines are LABELLED as team
  lines ("team median", not "median"). A team statistic under a personal-
  sounding label is the one genuinely misleading outcome.

Length is a consequence of coverage, not a target. A member who worked three
days gets three days and a shorter report than before — that is correct output.

## Where features appear

See `WHERE-THINGS-ARE.md` — a full feature → screen map, plus the non-goals.

## Seats

A seat is **an active OR invited membership, plus any outstanding invitation
with no membership behind it** (deduped by address — roster + emailed invite for
one person is one seat). One function, `orgs/seats.ts`, and all four doors
enforce with it: emailed invites, `/users/invite`, roster CSV import, auto-join.

The desktop now reaches the first three through `adminOpForDevice`
(`org-invite`, `user-invite`, `roster-import`, plus `roster-template`), and it
enforces because those ops delegate to the SAME service methods rather than
reimplementing the write — `inviteUser` and `importRoster` own the seat check,
not the controllers. Anything added to that switch must delegate the same way.
Two shape differences from the web: the CSV arrives as a `{ csv }` string, not
multipart, so it is capped at 1 MB to leave room inside the signed envelope
against the 2 MB body limit; and the template is returned as text for the main
process to save, because the renderer cannot pick a path.

It used to mean active memberships only, which is how Napster reached 38 real
seats against a limit of 25 — a CSV import writes `invited` memberships and
nobody counted them until people started signing in.

`/users/invite` also only ever wrote the global USER row, so "add to roster"
added people to no org at all. It creates the membership now.

Limits are **not self-serve** — an admin who can raise their own ceiling has no
limit. Two operator paths, both restricted to `AUTH_PLATFORM_OPERATOR_EMAILS`:

- `pnpm org:seats [-- --slug X --set N]` — report every org, or set one.
- `/platform` in the web app → `PATCH /api/platform/orgs/:id/seat-limit`.

The allowlist is env-only on purpose: a stored role could be granted from inside
the product, so any escalation bug in a tenant surface would reach the platform.
Non-operators get 404, not 403. ORG is a global doc type, so seat-limit writes
cross no tenant boundary; the per-org seat counts are taken under an explicit
`runInOrg` and are counts only.

## Story and digest generation — what actually fires

Three surfaces, three different clocks, and the failure modes are quiet:

- **Member report + story** — that member's machine, one window per tick, six
  windows rotating. Server fallback when `ROPETEAM_STORY_API_KEY` is set.
- **Team digest** — a manager/admin machine on its 30s poll, OR a server-side
  refresh kicked by any *read* of a stale digest. Cached per `(orgId, windowFrom)`.
- `digestIsStale` is "any visible member worked since it was written", so on a
  working team it is true essentially always. There is no TTL.

**The digest silently stopped working once the team grew — twice over.** It is
told to keep every item of every member, so its output scales with headcount.
Measured on an 18-person team: ~16k input tokens, 68 items, **366 seconds**.

Two independent ceilings were killing it, and each hid behind the other:

1. `max_tokens` was 8000. The reply was cut mid-JSON at ~105s, `extractJson`
   returned null, and it read as a malformed answer rather than a truncated one.
2. Raising the ceiling exposed the next one: a non-streaming request sits silent
   while the model writes, and Node's fetch drops the socket at **300s** with a
   bare `fetch failed`. So the fix for (1) walked straight into (2).

Now: 32000 tokens, **streamed** (bytes keep moving, so no idle timeout),
`MAX_DIGEST_ITEMS_PER_MEMBER` caps the input, and a `stop_reason: 'max_tokens'`
reply is reported as "ran out of room" rather than "unusable response".

The desktop had the same shape of bug: `DIGEST_TIMEOUT_MS` was 240s against a
366s job, so a manager's own machine — the FREE path — was killed every time.
That is why only one digest ever existed and its source was `server`. Now 900s.

`pnpm digest:probe -- --org <slug> [--generate] [--max N]` reproduces the whole
thing against any database and says exactly which ceiling it hit. Reach for it
first: the server fallback swallows every failure by design, so a digest that
has not regenerated in eleven hours looks identical to one with nothing to do.

**The report had the same bug, and it was self-inflicted.** Making the report a
day spine multiplied its output — a block per session with a headline, detail
and bullets — while `REPORT_MAX_TOKENS` stayed at 4000, the size of the old
shape. Measured on a 17-session week: 4667 tokens needed, so every report was
cut mid-JSON. Now 16000, and the desktop's `RUN_TIMEOUT_MS` went 180s → 420s for
the same reason (a real week takes ~100s to write, and killing it pushed the
member onto the paid server path). `pnpm report:probe -- --org <slug> --email X
[--generate] [--save] [--max N]` is the digest probe's twin; `--save` is the one
that proves a manager sees a timeline, because it exercises `mergeSpineProse`.
**If you widen what a prompt asks for, re-measure its ceiling in the same
change** — the output budget is part of the format, not a constant.

**The story grew too, and the interesting failures were in the prompt.** It is a
full arc now — headline, the headline work, the breadth, a THROUGHLINE paragraph
(what the threads add up to, which is the one thing a per-session report cannot
give a manager), then friction and next only if the inputs hold them. `pnpm
story:probe -- --org X --email Y --generate --print` measures and prints it.
Three things learned by measuring rather than reasoning:

- **One adjective out-argued the whole length rule.** The prompt opened "you are
  writing a SHORT progress STORY"; asking for ~400 words underneath that changed
  nothing until the word went.
- **Per-paragraph sentence counts beat any total.** 4 paragraphs × 5 sentences
  cannot reach 400 words, and two of the four are conditional, so the model was
  obeying the shape and ignoring the target. Fix the shape, not the number.
- **Extra length gets filled with file names.** The first longer draft listed
  `boot.js, runtime.js, avatar-bridge.ts` — a file inventory is volume wearing
  the costume of detail, and it is the same failure Edo flagged as "too much
  focus on cost". The prompt now bans source file names outright: name the
  feature, subsystem or product area.

Length still had to be capped honestly: a truncated STORY is more dangerous than
a truncated report, because prose cut mid-sentence saves cleanly and reads as
finished, where the report's JSON fails to parse and is discarded. Hence
`MAX_TOKENS = 2200` against ~460 measured, plus a `stop_reason` check that says
so out loud. The story stays NON-streaming on purpose — measured at 13s, the
300s socket drop is not in play; the rule is how long the model writes, not
which endpoint it is. The desktop's story call also had to stop inheriting the
90s CLI default (`story-gen.cjs` now passes 240s).

**One bucket per org per week, and the server decides which.** Three surfaces
used to name it for themselves — the web sent nothing (EPOCH), the weekly email
used the SERVER's Monday, a manager's desktop used Monday on that laptop. So a
digest generated free on a manager's machine landed where no screen looked, the
page stayed empty, and the server paid to build it again. `digest-window.ts`
computes the week start in the ORG's timezone and every digest path normalizes
through it, ignoring whatever the caller sent. The desktop needed no change: it
pushes back the `from` the server handed it.

**A digest is an ORG artifact — never build it from the caller's visibility.**
It is cached per (org, week) and served to every manager, but generation used
to filter reports through whoever triggered the rebuild. A team manager
reading the Overview therefore quietly rewrote the org digest down to their
own teams — watched live: covered 17 at noon, 10 by evening, and the coverage
warning blamed "31 of 39 apps not running". Reads are gated
(assertCanReadDigest); the artifact itself is always org-wide now, and the
spec that used to pin caller-scoping pins the opposite.

**Never ask the model whose work something is.** The digest flattens every
member's items into one list, and it used to carry `memberId` straight out of
the reply (`str(src.memberId, 80)`). Across a real team it got some wrong —
measured at 4 of 24: one person's launch work filed under a colleague who had
never touched that repo, another's under a third member. The insight layer then
built findings on top, reporting people as "spread across 3 projects" for work
they never did. Ownership now comes from the sessions an item cites
(`memberBySession` / `ownerOf`), majority wins, and a correction is logged. The
model's id survives only when an item cites nothing we hold.

Same rule as the project name, and worth stating once: **if the server already
knows a fact, do not route it through the model.** Titles and prose are the
model's job; who did it, which project it was, and every number are not.

**The org timezone is load-bearing, not cosmetic.** Each member's desktop keys
its REPORT to that laptop's local week start, and the digest reads one bucket
keyed to the ORG's timezone — so the two only meet when the org timezone matches
where people actually work. Napster was set to `UTC` while its team is on IST:
20 members' reports sat at `2026-07-26T18:30Z` (their Monday) while the digest
looked at `2026-07-27T00:00Z` and found one. Set to `Asia/Kolkata`, they line up.
If a team's digest suddenly covers almost nobody, check this before anything else.

That limitation is fixed: `listReportsForWindow` matches week reports by RANGE
(±26h around the org bucket), pinned to `windowLabel === 'This Week'` so a
Monday "Today" window cannot sneak in, one report per member with the exact
bucket preferred. Measured on live data: coverage went 14 → 17 the moment it
landed — two US machines' reports sat in `2026-08-03T04:00Z` while the digest
read `2026-08-02T18:30Z`. The related trap: `report.service.spec.ts` pins weeks
to fixed dates, so its clock is frozen mid-week — on a real Monday, 7 of its
tests failed for everyone.

**Presence is not "app is running".** `lastActivity` is stamped on every
heartbeat (45s) and every batch (3 min), so a status derived from it alone made
an app left open all weekend read 'active' forever — and the Team card printed
"Working…" over it. `status: 'active'` now also requires a live sitting, and a
sitting older than `ACTIVE_WINDOW_MS` is dropped on read. `devshape.js` on the
desktop recomputes status client-side and mirrors the same rule; changing one
without the other silently reintroduces the bug.

## A project is the REPO, not the folder you ran claude from

Two bugs live here and the second is the dangerous one.

Claude Code's project-directory name encodes the cwd with every `/` written as
`-`, which is lossy — that is why the old reader turned `ropeteam-api` into
`api` and `learn-admin-ui` into `ui`. The transcript records its real `cwd`, so
`projectNameFromContent` reads that.

But the cwd's own basename is not the project either. Anyone who runs claude
from a subdirectory reports the subdirectory: measured on one machine, **`app`
was a single "project" spanning 11 unrelated repos and 434 sessions** —
ropeteam-api, ropeteam-ui, comex-api, mentorsite-ui and more. Wrongly MERGING
has no symptom; it silently suppresses genuine single-owner risk, where wrongly
splitting at least produces a card somebody questions. So: collapse
`<repo>/.claude/worktrees/<slug>` to the repo, walk up to the nearest `.git`,
and keep the folder name only when the work is in no repo at all (HR notes,
content, one-off scripts — where it really is the best answer).

`repoRootOf` memoizes per directory and uses `existsSync` only. **Never shell
out to `git`** — a packaged Electron app may have no git on PATH, and a call
blocking on an unmounted volume stalls the whole read. A test asserts the file
contains no `child_process`.

**The git remote was considered and rejected on measurement**, not taste: zero
of 122 origins on a real machine mapped to more than one folder, so its only
unique power — joining clones across machines — had no observed instance, while
20 folders had names differing from their remote and template clones would merge
invisibly. Repo-root walk-up reached 46 identities from 80 cwds; adding the
remote reached the same and bought five new failure modes plus repo URLs
leaving the machine, which contradicts the About-page promise. Instrument for
cross-machine duplicate clones before paying for it.

**That instrumentation happened (2026-08-05), and the cross-machine case is
real** — measured on the live database: `mentorsite-api` (5 members) and
`mentor-api` (1 member) are the same repo under two clone names, and one
product was split across TWELVE date-stamped folders (`companion-app-29072026-
v1` …). So the repo now names ITSELF: `manifestNameOf(root)` in
`dataReader.cjs` prefers the manifest's own name — `package.json`,
`composer.json`, `pyproject.toml`, `go.mod` (major-version tails stripped),
`Cargo.toml`, first present wins, scope/vendor prefixes dropped — over the
clone folder's basename. Same string in every clone, read locally,
deterministic; identity is never a model guess (AI-based project identity was
proposed and refused — a 95%-right guess silently merges wrong projects, the
failure with no symptom). `GENERIC_MANIFEST` refuses template defaults
(`my-app`, `app`, `api`…) so two scaffolds cannot merge; a repo with no
manifest keeps its folder name. Names self-heal on each member's next sync,
same as the cwd fix. One accepted edge: an exclusion recorded under the old
clone name may not suffix-match the manifest name.

## Project names come from `cwd`, never from the transcript path

Claude Code encodes the working directory into its project directory name by
writing every `/` as `-`, which is lossy — a hyphen that was in the folder name
is indistinguishable from one that was a slash. Keeping the last token gave
`ropeteam-api` → `api`, `learn-admin-ui` → `ui`, and collapsed every `*-app`
repo into one bucket, which also merged their cost rollups. The transcript
records its own `cwd`, so `projectNameFromContent` reads that and only falls
back to the encoded label when a file has none.

Two consequences worth remembering:

- Sessions merge by id on every sync, so names self-heal on the next batch from
  an updated desktop. Stored reports keep the old name until regenerated.
- `excludedProjects` matching is **suffix-aware** for exactly this reason: an
  exclusion recorded as `api` must keep matching once sessions start arriving as
  `ropeteam-api`, or work somebody deliberately purged reappears.

## Build screenshots match the APP, not the folder

Measured on a real team: **1 shot across 229 sessions**. The gate required the
window title to contain the project name — and the project name is now the REPO
(`ropeteam-ui`), while the browser tab says `Ropeteam`. `"ropeteam".includes(
"ropeteam-ui")` is false, so almost nothing could ever match. The `localhost`
signal was worth points but was then discarded, because identity was required
separately and a port did not count as identity.

Worse, the only other accepted identity was `opts.productName`, passed as
`app.getName()` — **our own app**. So the one title that reliably passed was
Ropeteam's own window, which is the opposite of the intent.

`projectAliases(projectName, projectPath)` now asks the project what it calls
itself: `package.json` (`name`, `productName`, `displayName`,
`build.productName`), the `<title>` in `index.html`, a `--port` out of the
scripts (a dev server is a strong identity — the member has only one thing on
that port), plus the repo name's own tokens minus generic ones (`api`, `app`,
`web`, `src`…, or "API Reference — Postman" would match). `projectPath` was
already on every session, so this costs no new plumbing.

An identity match is still REQUIRED — a bare `localhost` hit only boosts a real
match, never creates one — and `DENY_RE` refuses Slack/Mail/1Password/Notes and
friends outright, so widening what counts as identity cannot start capturing a
private surface. `no-window-match` now reports the aliases it tried.

## Copy a manager reads about someone else

Never name a machine, a CLI, a device, a sync, a snapshot, or an HTTP status.
Raw upstream error text is never interpolated into user-facing copy — it is
written on someone else's laptop and was never meant to be read. The story card
used to print "their machine couldn't write one" *next to a story it had just
rendered*, because the generator-health note was gated only on the health blob
existing, never on whether a story was on screen. That note is gone.

## Open work, highest value first

1. ~~**Local-only marker on the desktop feed**~~ Done, together with the naming
   collision that caused it. "Feed" meant two different things: on the web it is
   the whole TEAM's activity (manager-only, synced, never a prompt); on the
   desktop it was the member's OWN local history WITH raw prompts. Same word,
   opposite audiences — and nothing on screen distinguished them.

   The desktop tab is **"My feed"** now and carries a `.local-only-note` saying
   "On this machine only… your manager sees titles, AI summaries and totals,
   never this". The desktop also gained **"Team feed"** (`components/TeamFeed.jsx`,
   manager-only, reading the same `useTeamSnapshot` the Climb and Team analytics
   already poll, so it costs no request) — the web's Feed page, on the app.
   Both live at ONE rail destination with two tabs, the shape the web uses for
   Work; the rail reads "Feed" for a manager and "My feed" for everyone else.
   A deep link carries a session id that only exists locally, so it pins the
   tab to mine — otherwise a tray "Open Feed" would drop the clicked session.

   **Team analytics is manager-only now**, and why it was not is worth keeping:
   it scoped server-side to a "team" of one, so a plain member's only route to
   their OWN report/story/1:1 was to browse a team containing just themselves.
   Gating it without replacing it would have removed a member's access to their
   own work. Members get **"My work"** instead — the same `MemberAnalytics`
   page, opened directly. `MANAGER_PAGES` refuses to render `team`, and a
   non-manager sent there (the tray still lists it in `VALID_MODES`) is
   redirected to `mywork` rather than shown a blank page.

   **"My feed" on the web stops being structurally impossible once org
   transcript sync is on** — conversations reach the org server encrypted, so
   a web version becomes a read-door question rather than a data question.
   Private sessions and pre-consent history still exist only on the member's
   machine, so the web copy can never claim completeness.
2. ~~**Brain is decorative**~~ Done — and renamed **The Climb** (2026-08-05):
   the org drawn on the mountain, one rope per team hanging from the summit
   ridge, one climber per member (`pages/Climb` + `components/Climb/ClimbField`
   on web, route `/climb` with a `/brain` redirect; `ClimbView.jsx` on app,
   internal nav key still `brain` — same key≠label precedent as `teams2`).
   It reads the SAME cached digest the Overview story does (one `teamDigest`
   fetch, no new generation): climbers sized by shipped impact (Σ
   `rubric.impact` of shipped items — a visual, never a printed per-person
   score), "worked together" edges from digest projects ∪ live synced sessions
   (amber when the shared project is churning), insight findings pinned to
   their `memberIds` as tone badges, coral/amber pulse where attention is
   needed, a dashed ring for "no report in the digest", and a ranked "Needs
   you now" rail — hover highlights who a finding is about, ✓ is the same
   mark-handled the Overview records, click opens the member. The old hover
   card's per-person "Spend today" is gone — it broke the
   cost-never-beside-a-name rule. Placement carries NO signal on purpose:
   rope = team (big teams split at `ROPE_CAP`), height = seeded spacing —
   height tracking a metric would be a leaderboard read at a glance. When the
   org has ≤1 real team (Napster today), ropes group by each climber's
   dominant SHARED project this week instead — labelled at the anchor, tokens
   decide, private sessions never place anyone — because id-sliced ropes of
   one team say nothing, and a one-person project rope is single-owner risk
   made spatial. The
   mountain asset's soft alpha edge vanishes on the DARK theme, so `RIDGE`
   is sampled against the dark-visible lip, not the geometric edge; node
   dimming is nearly abandoned (transparency reads as invisible on a photo,
   quiet is the status dot's job) and the ring is theme ink, not team colour.
3. **Feed → its own nav route with click-to-expand.** One line per event,
   expanding into session detail. It is a daily habit surface and should not be
   something you scroll past Overview to reach.
4. ~~**Remaining app/web parity.**~~ Done. The desktop member view is now
   `src/components/MemberAnalytics.jsx` (lifted out of `App.jsx`) and carries
   every panel the web page has: report, 1:1 prep, story, KPI tiles, Recent,
   the two trend charts, Top projects, Cost by model, Model breakdown, Tokens
   by type, Signals, Check-ins, Costliest sub-tasks, Activities dialog. It
   reads `windows[win]` like the web does, so the tiles, the tables and the
   charts all answer to one timeframe control. Two deliberate differences
   remain: no demo/sample mode (an unsynced member gets the honest empty
   state), and one `← Overview` tab instead of the web's back-link variants,
   because this app has no router.
   The nav is a **left icon rail** now (`SideNav`), matching the web's
   Sidebar — brand mark, 44px icon tile, uppercase label. The rail is the
   window drag region and its 38px top padding is where the traffic lights
   sit; `.win-header` drags too so the content half is grabbable.

   Two naming traps this cleaned up, both worth not reintroducing:
   - **"Analytics" meant two different things.** On the web it is a member's
     work page; on the app it was your own token spend. The app tab is
     **"My usage"** now, and **"Team"** became **"Team analytics"** — the
     web's name for the same browse-then-open job.
   - A member's page rides the `dashboard` nav key *with an arg*, so the rail
     would light up "My usage" while showing someone else. `SideNav`'s
     `active` maps that case back to `team`.

   Clicking a card in Team analytics goes to that member's page. It used to
   throw: `ManagerTeamView` called `goto(...)` but `TeamWindow` never passed
   it down, and the plain-member branch opened a modal instead. Both branches
   navigate now, and the dead `MemberDetail` / `MemberDetailContent` overlay
   they used went with it.
5. **Notarize the desktop build** — needs `APPLE_ID` /
   `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`. Until then testers
   right-click → Open.
6. **Per-org digital twin** — one global `ROPETEAM_NAPSTER_COMPANION_ID` today.
7. Napster commercial asks: concurrency cap (5 WebRTC sessions per org, shared
   across all their customers), delete/list endpoints, retention, SLA.

`PENDING.md` has the longer list. `ADMIN.local.md` (gitignored) has the runbook:
purge shortcut, history floor, env knobs.

## The voice agent's tools

A member on a check-in call was asked, out loud, for their **"member ID"** while
the agent wrapped up. Three things had to be true, and the root one is the rule
this codebase keeps relearning: **identity must never be a model-supplied
argument.**

- `save_checkin` fires at the END of a call and declared `required:
  ['memberId', ...]`. A required argument is one the agent will ask a human for.
- The webhook's own error text said `'memberId is required'` — handing a voice
  agent, mid-conversation, a string it can read out as a question. Tool errors
  are now ONE instruction that names no parameter and says *do not ask*; the
  real reason is logged server-side.
- `TOOL_SESSION_TTL_MS` was 30 min, so a longer call expired its own session and
  failed exactly when it told the member their check-in was saved. Now 4h.

Identity is resolved server-side from `sessionRef` (`resolveToolSession`), which
is injected into the agent's per-call instructions along with `memberId`.

**Making those parameters optional was tried and reverted within the hour.** The
reasoning was "a required argument is one the agent will ask a human for" — but
that was the wrong culprit. With them optional the model simply stopped sending
them: tool calls arrived as `keys=[done,today]`, nothing resolved, and check-ins
were lost silently. A confusing question traded for data loss is a bad trade.
The asking came from the ERROR TEXT, not the schema. **Required schema +
un-askable error** is the pairing that works.

Failures now log what ARRIVED — `keys=[…] ref=? memberId=? openSessions=N` — at
error level, because the previous warn told you nothing and had rolled out of the
window by the time anyone looked. `openSessions=0` is the tell for a restart.

**The real failure, once the logs could be read:** `ref=yes memberId=yes
openSessions=1` — the agent sent everything correctly, a live session existed,
and the check-in was refused anyway. `resolveToolSession` returned the moment
the REF missed and never looked at the memberId beside it. Agents keep
cross-session memory (`externalClientId`), so echoing a sessionRef from an
earlier call is normal rather than exceptional, and any deploy invalidates every
ref regardless. A stale ref now falls through to the memberId path — no weaker,
since that was already the accepted route when no ref is sent, and the STORE
decides what is open for whom. A valid ref naming a different member is still
refused.

**Two traps when reading these logs.** `railway logs` scopes to the CURRENT
deployment, so a redeploy makes the history look empty — and it returns **zero
lines for REMOVED deployments**, so a failure from before the last deploy is only
reachable from the Railway UI (which keeps a week). Second, tool sessions are
**in-memory by design**, so ANY deploy drops every in-flight call: a member mid
check-in is told it could not be saved. Deploying during working hours costs
check-ins.

**Changing a live tool** (measured, and the script's old docs had it backwards):
a function's `id` IS its `name`, so `ROPETEAM_NAPSTER_FUNCTION_IDS` holds names
and a definition change needs **no env edit and no agent migration**. `POST
/public/functions` on an existing name is **409**; `PUT /public/functions/{name}`
replaces it in place and applies immediately (`PATCH` is 405). GET it first —
that response is your rollback.

## Screen Recording is a one-way door

macOS never re-prompts once a user declines, and TCC keys on the **code
signature**, so reinstalling the app does not reset it either. A member who
clicked Deny had to be told to run
`open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"`
in a terminal, because nothing on screen could take them there:

- the native dialog fires at most **once per 24h**, 2.5s after launch, so it is
  easy to miss and gone once dismissed;
- the only other surface was a **sentence** in the feed describing where to
  click — and the renderer could not have opened it anyway, since
  `shell:openExternal` refuses anything that is not `http(s)`, deliberately.

There is now a dedicated `perm:openScreenRecording` channel with a **hard-coded**
destination — the renderer picks nothing, so the no-renderer-controlled-URL rule
still holds — plus `perm:screenStatus` for live state. Both the feed note and a
Settings section carry a real button, and both say the thing nobody knows: it
will not ask again, and reinstalling does not help. Settings re-reads the status
on window focus, so coming back from System Settings does not leave a stale
"declined" on screen.

## Nothing checks React hook order — a python script does

Settings went blank with a minified **React #310** ("rendered more hooks than
during the previous render"). The cause: a `useState` added just above the JSX,
which sits BELOW `if (!draft) return <Loading/>` — so on the first render the
hook never ran, and on the second it did.

What makes this worth a rule: **nothing catches it.** There is no ESLint in
either client repo, so `react-hooks/rules-of-hooks` never runs, and `vite build`
plus `node --check` both pass. The only symptom is a blank screen at runtime.

`pnpm --dir app check:hooks` (`scripts/check-hook-order.py`) refuses a hook
declared after an early return, and has a test: reintroduce the bug and it exits
1. A full sweep of both repos found Settings was the ONLY instance — the first
two passes reported 13 and then 5, all false positives from segmenting on
capitalised names only, which treated custom hooks (`useMyTeams`) and helpers
(`sortDevs`) as part of the component above them. Segment on any TOP-LEVEL
declaration.

**In JSX, put every hook above every early return.** The desktop renderer has no
typechecking either, so this and `live is not defined` are the same class: a
clean build proves nothing about a screen nobody opened.

That class shipped a third time (`UserCog is not defined` — a nav icon added
without its import, because a python edit's replace no-oped on a line that had
since changed). `pnpm --dir app check:undef` (eslint, ONE rule: `no-undef`,
`--no-inline-config` so stale disable comments referencing uninstalled plugins
don't error) now catches all three. Run it with `check:hooks` before packaging.

## The transcript scan is the app's biggest memory cost

A member's app crash-looped on `ERR_WORKER_OUT_OF_MEMORY: Worker terminated due
to reaching memory limit`, every 30s tick, taking the UI with it. Measured on a
2.4GB tree (5,612 `.jsonl`): **31s, 649MB heap, 1.7GB RSS, 37MB serialized**.

Two causes, both now fixed, and the second is the decisive one:

- `readAllCached` held the PREVIOUS result while building the next, so peak heap
  at the handover was two full scans (~1.3GB). It drops the old one first now.
- The worker was created with **no `resourceLimits`**, so it ran on whatever
  default Node handed it. Reproduced exactly: `maxOldGenerationSizeMb: 256` →
  `ERR_WORKER_OUT_OF_MEMORY`; `4096` → completes in 7s. It is set explicitly now
  (`USAGE_WORKER_HEAP_MB`).

An OOM kill also used to respawn straight into the same doomed scan on the next
tick — a crash loop. There is a 10-minute backoff and a log line that says what
happened instead of the raw worker message.

`pnpm --dir app test:usage` asserts all three from source, because the failure
only appears on a machine with enough history — never the one running the tests.

**The scan is incremental now**, which is what makes the app cheap to run rather
than merely survivable. Each file's parse is cached against `(mtimeMs, size)` in
`_fileCache`; transcripts are append-only, so a changed file is one the member is
working in right now. Measured on the same 2.4GB tree: **9.5s cold, 169ms when
nothing changed**. Heap is back at parity with the old full scan (671MB vs 649MB)
because the assembled result shares the cached objects.

`scanSignature()` and the result-level `_scanCache` are gone. That pair walked
every file to fingerprint the tree and then re-parsed ALL of it whenever any byte
moved — the common case for someone actively working — while also retaining a
second copy of the result. `readAllCached()` now just delegates.

Three things this design has to get right, all pinned by `test:scan`:

- **Dedup genuinely spans files.** Measured: 1,096 requestIds and 1,263 tool_use
  ids appear in more than one file. A cached parse therefore cannot be trusted
  blindly — `claimsSeenIds` re-parses the rare file whose ids an earlier file
  already claimed, and `absorbIds` registers a reused parse so later files still
  dedup against it. Skipping this double-counts ~1% of spend.
- **The fold phase mutates sessions** (a parent absorbs its children's cost), so
  cached session objects are never handed to it — `readAll` passes a shallow
  clone, or every scan would compound the last one's totals.
- **Inputs are collected BEFORE the "no billable usage" guard.** Returning early
  from the per-file parse dropped the typed words of any session with no
  assistant response. Nothing else changed, so no test would have caught it; it
  was found by diffing the whole result against the previous implementation on a
  frozen tree (`HOME=<snapshot>`, since `CLAUDE_CONFIG_DIR` only ADDS a root).

**Never read a transcript whole.** `fs.readFileSync(file, 'utf8')` was the real
ceiling, and no worker heap setting fixes it. A member wrote a book with Claude
— thousands of pages and images — and Claude Code stores images as base64 INSIDE
the transcript, so his tree is ~200GB. He crash-looped on 1.6.22, which already
had the 4096MB worker cap AND the incremental scan.

It was already costing us on ordinary machines: a 652MB transcript here is past
Node's ~512MB string limit, so the read threw, the `catch` dropped the session,
and **$9,551 of spend — 40% of the total — was invisible.** Recovering it also
moved 3 agent runs from top-level into their real parent, which is why the
session count went DOWN while records went up.

`forEachLine` reads 1MB chunks and caps a single line at `MAX_LINE_BYTES`; an
oversized line keeps its head and tail, which is where `usage`, `requestId` and
`timestamp` live, so spend still counts and only the image payload is dropped
(`salvageLine`). The project name comes from a sampled head now — it used to
regex the entire file as one string.

**Memory is bounded three ways now**, because a heavy user hits the heap ceiling
before anything else:

- Records older than 45 days collapse into (bucket, project, model) buckets —
  12h up to a quarter, then daily. **Lossless for every view**, because no window
  renders old data more finely than that (today 5min · week 30min · month 3h ·
  quarter 12h · year/all 24h), and buckets align to LOCAL midnight so nothing
  drifts across a day. Measured: 96,943 → 47,676 records, payload 36MB → 21MB,
  and all six dashboard windows report identical cost/tokens/requests.
  `aggregate.js` must read `r.requests ?? 1` — a collapsed record stands for many.
- `_fileCache` is capped at `MAX_CACHED_SOURCE_BYTES` of source. Past it, files
  still parse and still count, they are just not remembered: the scan gets slower
  instead of dying. This matters because the cache retains a parse for EVERY file
  (5,612 on the measured tree) while only 56 sessions survive folding — the cache,
  not the result, is what holds the memory.
- The worker heap cap is explicit (`USAGE_WORKER_HEAP_MB`).

**A crash report now says which build it came from.** Two arrived without it and
every conclusion was a guess. Startup logs version/electron/node, and the worker
reports `scan Xms · N sessions · N records · heap · rss` through the message home
— a worker has its OWN console, so anything it logs directly never reaches the
file the main process writes.

That diff is the verification worth repeating for any change here: cold output
must be byte-identical to the old implementation, and the incremental result must
equal a from-scratch scan after append / add / remove / rewrite.

## Things that have bitten us

- **Electron 31 was flagged malicious by macOS** — Apple *revoked* 31.7.7's
  notarization and it is the last of that line. Upgraded to 38. If this recurs,
  check `spctl -a -vvv -t exec` before assuming a signing problem.
- `railway variables --set "KEY="` with an empty value **silently no-ops**. Use
  `railway variables delete KEY`.
- **`railway up` must run from `app/`, not the repo root.** The Dockerfile,
  `railway.json` and `package.json` all live there; from the root Railpack sees
  only markdown and `app/`, cannot identify a language, and fails the build
  before it starts. The error names no directory — it prints the file listing it
  analyzed, which is the tell. Cost two failed deploys. The running instance is
  untouched by a failed build, so the only symptom is a red deployment.
- `railway up` returns before the new instance serves — a readiness check can pass
  against the old one. Poll for a behaviour the new code has.
- Vercel serves `ropeteam.ai` via a 308 to `www` — absolute URLs in meta tags must
  use the `www` host or scrapers that do not follow redirects break.
- The web app emits **two** CSS bundles; only one contains the custom classes.
  Grep for the class before concluding a style did not build.
- `@apply` cannot reference a custom (non-Tailwind) class in Tailwind v4.

## Glass

Two treatments, matched from wope.com's actual computed values and shared by both
apps. Getting this backwards is the common mistake:

- **`.glass`** — content panels. Light translucent veil, hairline accent-tinted
  border, blur, **no shadow**. Depth on something that is not floating reads as a
  bug.
- **`.glass-overlay`** — modals and popovers. A fill made of the page's own
  colour, plus a large shadow in the **background colour, not black** — black
  muddies a tinted page.

Neither reads as glass without ambient colour behind it: `.app-bg` (web) and
`#root` (desktop) carry fixed-attachment accent orbs for exactly that reason. And
do not make a card translucent if a rotating conic border sheen sits behind it —
the whole cone shows through the face.

## A colour in JS is a token, not a value

The web theme toggle used to `window.location.reload()`, losing filters, scroll,
selection and every open dialog, and re-fetching the page. The cause was
eighteen copies of the same helper resolving `getComputedStyle` at MODULE
scope: a `const CORAL = cssVar('--belay', …)` freezes at import, so every chart
kept the ink of whatever theme was active when the bundle loaded.

One `cssVar` in `services/theme.ts` now returns `var(--name, fallback)`. The
browser resolves it at paint, so **nothing re-renders** — that is the whole
point, and it is why this is cheaper than threading `useTheme()` through
nineteen files.

The complication was real and is worth knowing before you write a colour:
**`${CORAL}59` cannot work on a `var()`**, and 54 sites did exactly that.
`withAlpha(color, alpha)` is the replacement — `color-mix(in oklab, … , transparent)`
for a token, the original `rgba()` for a literal hex, so fixed palettes are
byte-identical to before. Never append hex alpha to a colour in JS again.

Canvas is the one place a token cannot go: chart.js writes to a bitmap and
never sees CSS. `ScoreSparkline` flattens with `resolveColor()` and depends on
`useTheme()` so it redraws on a flip; `getChartTheme()` was already render-time.
Recharts is safe — it renders SVG, and `var()` resolves in a presentation
attribute. The desktop never had the bug: `chartTheme()` reads inside the
function and its callers already use `useTheme()`.

# Code and Git Rules

## Code Comments

- Keep comments concise and natural, as written by a human developer.
- Never add verbose comments or comments that merely describe obvious code.
- Add a comment only when it explains non-obvious reasoning, behavior, or constraints.
- Never mention ticket numbers in source code or code comments.
- Never introduce placeholder or process comments containing:
    - TODO
    - FIXME
    - XXX
    - HACK
    - WIP
    - TBD
    - TEMP
    - DEBUG
    - LOG
- These restrictions apply to comments and temporary markers. They do not prohibit legitimate logging or debugging functionality.
- Do not add AI attribution or references to Claude in source code or comments.

## Commit Messages

- Commit messages must be concise and natural, as written by a human developer.
- Never add `Co-authored-by` trailers.
- Never mention Claude, AI assistance, or generated code.
- Use only the following commit types:
    - `feat`
    - `fix`
    - `chore`
    - `refactor`
    - `test`
    - `docs`
    - `style`
    - `ci`
    - `perf`
    - `build`
    - `merge`
    - `revert`

### With a ticket number

Use:

`type: (TICKET-NUMBER) concise description`

Example:

`feat: (TC-1234) add playlist filtering`

### Without a ticket number

Use:

`type: concise description`

Example:

`fix: prevent duplicate playlist entries`

- Never invent a ticket number.
- Never use `XXX` or another placeholder when no ticket number is available.
- Do not end the subject with a period.
- Do not add a detailed commit body unless I explicitly request one.

