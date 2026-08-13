# Report windows across timezones

Status: agreed and shipped 2026-08-08 — phases 1 and 2 in full, phase 3 except
KPI tile alignment (the charts still filter by the viewer's clock; the report
card names its day, so the seam is visible rather than confusing) and
per-region digest email timing.

## The problem

A work report is an expensive generated artifact cached per (member, window).
Three production bugs taught us the same lesson from three directions:

1. **Viewer-clock keys fork the cache.** Each client keyed "Today" to its own
   local midnight, so an IST team wrote `18:30Z` buckets while a New York
   owner read `04:00Z` ones — the reports existed and his screen said nobody
   had one, and every read paid the server to regenerate into a bucket only he
   would ever see.
2. **Write-only keys hide paid work.** Device pushes were saved under a
   label-suffixed key that reads never consulted, so the server regenerated
   what members' machines had already produced for free.
3. **The org clock is wrong for people far from it.** With one org timezone
   deciding where a day begins, a California member's 8pm work files under
   the org's _tomorrow_, and a manager west of the team spends every
   afternoon looking at the org's empty new day.

Orgs in talks span Australia, India, the US and the UK, so #3 stops being
theoretical soon.

## Where we are today (shipped 2026-08-07)

One authority: the server resolves every read, push and prepare to the org
timezone's canonical window start (`report-window.ts`), keys include the
window label, and a sweep backfills members whose devices didn't generate.
Correct for single-region orgs; #3 remains for multi-region ones.

## The design: three layers, one clock each

### 1. Generation runs on the worker's clock

Every member has an effective timezone: reported by their desktop app on
heartbeat (`Intl.DateTimeFormat().resolvedOptions().timeZone`), falling back
to the org timezone, then UTC. A member's "Aug 7" report covers _their_
Aug 7 — the only definition under which someone's evening work lands in their
own day. It also makes the device the naturally correct generator again: the
windows a member's machine computes locally ARE their windows.

### 2. Storage keys on the date

One artifact per member per window, keyed by business date — `2026-08-07`,
week-of-`2026-08-03`, `2026-08`, `2026-Q3`, `2026`, all-time. A date string is
the cross-timezone rendezvous: everyone who asks for Aug 7 means the same
social day, so one date is one bucket and one generation, however many
timezones read it. The member's timezone defines only the span _behind_ the
date, so a member changing zones shifts future spans without invalidating any
key.

### 3. Reads select on the viewer's clock, with a latest-day fallback

The viewer's client names _their_ current date (recoverable today from the
local-midnight instant clients already send). Per member, the server returns
that member's report for that date — and when the member's day has not
meaningfully started, their most recent completed day instead, labeled
("Latest · Thu 7 Aug PDT"). Selection is display logic, never generation, so
it costs nothing. "No report yet" appears only when the member truly has
nothing recent.

### Who owns which clock

| Artifact                                          | Clock                 |
| ------------------------------------------------- | --------------------- |
| Member report spans (day/week/month/quarter/year) | The member's timezone |
| Which date a "Today" click asks for               | The viewer's timezone |
| Team digest, one-pager, weekly email              | The org's timezone    |
| Sweep pacing, staleness, age floors               | Absolute time         |

### Walkthrough: London manager, Friday 9am UK

- Sydney member (UTC+10): their Friday is nearly over — full Friday report.
- India member: mid-afternoon — substantial Friday report.
- UK member: Friday morning so far.
- California member: their Friday hasn't begun — the fallback shows
  Thursday's complete report, labeled as Thursday.

Nobody sees an empty panel while work exists, every card names its day, and
each member's work sits under the day they lived.

## Rules and edges

- **Timezone changes are sticky.** A member's zone updates only after the new
  zone persists across heartbeats for ~a day, so one airport session doesn't
  reshuffle their buckets. The zone used is stored inside each report.
- **DST**: spans come from the timezone database per date (a "day" is
  sometimes 23 or 25 hours). Never `date × 24h` arithmetic.
- **Weeks start Monday** in the owning clock — product-wide convention today.
  Sunday-start weeks would be a per-org setting across all layers, not a
  patch here.
- **Midnight-spanning sessions** land on one side of the boundary; the day
  spine's "continued" marker remains the honest treatment.
- **Two viewers can correctly see different days** near boundaries. The date
  label on the panel is what makes that self-explaining instead of a bug
  report.
- **KPI tiles** should adopt the report's resolved span (returned with the
  report) so the charts and the prose describe the same day.
- **How far back a date can be asked for** is bounded by session retention —
  a past date with no cached report can be generated on demand only while its
  sessions are still held.

## Existing data

No migration.

- For single-timezone orgs (Napster today: members, org and devices all IST)
  member-clock spans equal org-clock spans, so every existing bucket remains
  exactly where reads will look for it.
- Reports regenerate whenever stale, so active windows self-heal on their
  own; completed past days are already in the right buckets.
- Orphans from the pre-fix era (viewer-timezone buckets like `04:00Z`, for an
  IST org) are duplicates of work covered by the canonical buckets — they are
  simply never read again and age out.
- The one seam to avoid: an org onboarding with multi-region members BEFORE
  phase 2 ships would accumulate org-clock buckets that shift when member
  clocks arrive. Ship phase 2 first and the seam never exists.

## Overview / team digest

Unchanged by this design, deliberately.

- The digest stays an org-clock artifact — one shared story needs one clock —
  and its bucket is already server-authoritative regardless of which
  manager's machine generates it (the device echoes back the server's window).
- Generation stays device-first with the server fallback: any idle
  manager/admin device asks, the server hands it the org-wide prompt, and the
  server itself regenerates only when the cache is stale past the 15-minute
  floor and a key is configured. A multi-region org makes this _better_ — a
  UK manager's laptop is awake while the US sleeps, so the free path covers
  more of the clock.
- The digest is assembled from member week-reports by a range match that
  tolerates week starts up to ±26h from the org's Monday. Real zones span
  UTC-12..+14, so every member-clock Monday lands inside the band; labels
  keep Monday's "Today" reports out of it. Member-clock weeks therefore feed
  the digest with no changes.

## Phases

1. **Viewer-date selection + latest-day fallback + date label.** Org clock
   still defines spans. Kills every manager-facing empty-Today symptom;
   no schema change. (API resolver + report panels in app and web.)
2. **Member clocks.** Heartbeat carries the device zone; membership stores it
   with the sticky rule; the resolver interprets each member's date in their
   own zone; the sweep and evidence spine follow. This is the MNC-ready core
   and must land before a multi-region org onboards.
3. **Polish.** Explicit `date` API parameter, KPI span alignment, a Yesterday
   selector, per-region digest email timing if ever asked for.
