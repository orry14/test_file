# Where every feature shows up

A map from feature → the screen you see it on. Web = app.ropeteam.ai, App = the
desktop app.

## The manager surfaces

| Feature | Where | Who sees it |
|---|---|---|
| **Team story** (digest headline) | Web · Overview, top of page | admin, team manager |
| **Insights queue** — aging/repeat blockers, quiet risk, coverage gap, systemic churn, fragmentation, concentration, ramping, model-fit, knowledge spread, unacknowledged wins | Web · Overview, inside Team story | admin, team manager |
| **Mark handled / acknowledge** (the ✓ on each insight) | Web · Overview, on each insight row | admin, team manager |
| **All-clear** ("nothing needs you today") | Web · Overview, replaces the queue when quiet | admin, team manager |
| **Week-over-week deltas** (shipped/spent/blocked/churn) | Web · Overview, tiles under the insights | admin, team manager |
| **Needs queue** (model-written, from the digest) | Web · Overview, "From the digest" | admin, team manager |
| **Spend by impact** ("what did $X buy?") | Web · Overview, Team story | admin, team manager |
| **Projects + trend** (converging/steady/churning) | Web · Overview, Team story right column | admin, team manager |
| **Time to unblock** (median, vs prior period) | Web · Overview, Team story lower band | admin, team manager |
| **Scoping reference** (median cost by complexity) | Web · Overview, Team story lower band | admin, team manager |
| **Copy one-pager** | Web · Overview, Team story header button | admin, team manager |
| **Team feed** (all members, newest first, filterable) | Web · Overview, below the org graph | admin, team manager |
| **Team graph** (bar per member, coral = needs a belay) | Web · Overview | admin, team manager |
| **Check-in table** | Web · Overview | admin, team manager |
| **Weekly digest email** | Inbox, Monday 08:00 | admin, team manager |

## The member surfaces

| Feature | Where | Who sees it |
|---|---|---|
| **Work report** (items, rubric, receipts) | Web · Analytics → a member · App · Overview/Team/Climb → a member | admin, manager, or that member |
| **Impact override** (clickable impact dots) | Web · Analytics → a member, on each item · App, same | admin only |
| **1:1 prep card** | Web · Analytics → a member, under the report · App, same | admin, not on your own page |
| **Progress story** (narrative) | Web · Analytics → a member · App · Overview/Team/Climb → a member | admin, manager, or that member |
| **Your own token spend** (cost, models, projects — this machine) | App · My usage | just you, local only |
| **Activities dialog** (sessions behind the numbers) | Web · Analytics → a member, header button · App, same | same as the page |
| **KPI tiles, charts, signals** | Web · Analytics → a member, below the report · App, same | same as the page |
| **Build screenshots** (on report items + under the story) | Web · Analytics → a member · App, same — thumbnails, click for full size | same as the page |
| **Recent** (status, today, latest check-ins + sessions) | Web · Analytics → a member · App, same | same as the page |
| **Check-ins, Costliest sub-tasks, Model breakdown, Tokens by type** | Web · Analytics → a member · App, same | same as the page |
| **Personal feed** (your own sessions in detail) | App · Feed | just you, local only |
| **Project → org routing** (which org each project syncs to, or "don't sync") | Web · Projects · App · Projects — one stored setting, both clients edit it | just you |
| **Check-in composer** | App · Activity | just you |
| **The Climb** (spatial insight layer on the mountain: team ropes, impact-sized climbers, worked-together edges, pinned findings, "Needs you now" rail) | Web · The Climb · App · The Climb | admin, team manager |

## Admin / setup

| Feature | Where |
|---|---|
| **Reporting lines** (unassigned people, set a manager) | Web · Roles — moved off Overview deliberately |
| **Roles + roster** | Web · Roles |
| **Teams** | Web · Teams |
| **Device enrollment** | Web · Settings → devices |
| **Purge synced data** | Web · anywhere, ⌘⇧K (admins only, no nav entry) |
| **Import roster (xlsx)** | Web · Roles → Import |

## What runs where

- **Member work reports + progress stories** — generated on that member's own
  machine by their own Claude, pushed up. No server key needed. When
  `ROPETEAM_STORY_API_KEY` IS set, the server also generates them in the
  background whenever a member's machine hasn't — so the whole product works with
  no desktop app at all.
- **Team digest + 1:1 prep** — generated on any manager/admin machine that is
  running. Falls back to the server when none is, if `ROPETEAM_STORY_API_KEY` is
  set.
- **Insights, deltas, clear-time, scoping, one-pager** — computed on the server
  from stored reports. No model, no key, recomputed on every read so they are
  never stale relative to the digest.
- **Weekly digest email** — server, Monday 08:00, gated on
  `ROPETEAM_WEEKLY_DIGEST=true`.

## What is deliberately NOT built

Recorded so these read as decisions rather than gaps:

- No wellbeing or burnout inference from activity patterns.
- No after-hours or work-hours inference. Hourly activity does reach team views
  now (the trail sparkline, the Right-now line, presence dots), but it is never
  turned into an hours report or an after-hours flag.
- No per-person aggregate score, and the member list cannot be sorted by any
  metric — scores describe work items, never people.
- No cost figure next to a person's name; cost only ever sits beside the work it
  produced.
- Voice-call excerpts appear only on that member's own 1:1 prep card, never in
  the team digest.
