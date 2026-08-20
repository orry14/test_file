# Collab — internal dogfooding guide

Collab lets one developer's Claude read another project's **engineering context**
— its spec, decision log, file history, live overlaps and commit metadata —
without making the two people teammates.

It is **off for every organization by default** and must be switched on per org.

---

## Enabling Collab for an org

The flag is `collabMcp`, and it is **server-controlled only**. A member cannot
turn it on for themselves, no local setting can, and no bundled config can: the
desktop reads it from the server's companion config and stores it as
`collabMcp: rs.collabMcp === true`.

As an **org admin**, with a token scoped to the org you want to enable:

```bash
curl -X PATCH https://<api>/api/orgs/current \
  -H "authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"collabMcp": true, "workDetail": true}'
```

* `collabMcp` turns on the MCP surface (`project_context`, `project_decisions`,
  `who_knows_path`).
* `workDetail` is required as well for the **file-set** features — file history
  (`who_knows_path`) and live overlaps. Without it those return empty. The spec,
  the decision log and commit metadata still work: a commit sha is not file-set
  data, so that reader deliberately opts out of the gate.

Members pick the change up at their next config fetch (app start, or the
periodic refresh). No reinstall, no per-device step.

**Verify it applied to the intended org, and only that one:**

```bash
curl -s https://<api>/api/orgs/current -H "authorization: Bearer $ADMIN_TOKEN" | grep -o '"collabMcp":[a-z]*'
```

Repeat with a token from a different org and confirm it is absent or `false`.

---

## Inviting a collaborator

A project must **exist** first — projects are derived from synced work, so
someone has to have worked on it.

Anyone who natively works on the project, or org staff, may invite:

```bash
# 1. invite
curl -X POST https://<api>/api/ropeteam/project-access/invite \
  -H "authorization: Bearer $MEMBER_TOKEN" -H 'content-type: application/json' \
  -d '{"projectKey": "atlas-api", "memberId": "<their-member-id>"}'

# 2. THEY accept — an invitation on its own grants nothing
curl -X POST https://<api>/api/ropeteam/project-access/respond \
  -H "authorization: Bearer $THEIR_TOKEN" -H 'content-type: application/json' \
  -d '{"projectKey": "atlas-api", "accept": true}'
```

The invitee must be an active member of the **same org**. Cross-org grants are
impossible by construction.

See who has access:

```bash
curl -s "https://<api>/api/ropeteam/project-access?projectKey=atlas-api" \
  -H "authorization: Bearer $MEMBER_TOKEN"
```

---

## What a collaborator can access

Scoped to **the one project named in the grant**:

| Surface | What they get |
|---|---|
| `project_context` | The project's spec, and how much decision history exists |
| `project_decisions` | The decision log, optionally filtered by a query |
| `who_knows_path` | Who has worked on a given file, how many sessions, when last |
| Live overlap | Which files they and someone else are both editing right now |
| Committed changes | Commit **metadata** — sha, time, branch, remote |
| Context Rail | The above, in the Workbench side panel |

Commit **diffs** are read from the collaborator's own local clone with `git show`.
Ropeteam never uploads, stores or proxies source code for this feature.

## What a collaborator cannot access

* **Transcripts** — conversations, in any form
* **Session patches** and **source code**
* **Screenshots**
* **The project's chat room** — Collab's scope is `docs`, not the team's room
* **Any other project**, including ones they can see the name of
* **DMs**, the people directory, or general visibility of anyone on the project

They also do not become a teammate: `listTeammateIds()` is untouched, so they do
not appear on the org tree, in digests, or in manager-facing surfaces.

---

## Revoking access

```bash
curl -X POST https://<api>/api/ropeteam/project-access/revoke \
  -H "authorization: Bearer $MEMBER_TOKEN" -H 'content-type: application/json' \
  -d '{"projectKey": "atlas-api", "memberId": "<their-member-id>"}'
```

**It takes effect on their very next request.** Nothing caches the verdict.

This holds **even if they have since done work on the project themselves**.
Contributing puts someone on the project's derived roster, and that roster used
to grant access on its own; it no longer does when a grant row exists. Revoking
is also **reversible** — invite them again and they are back, with no repair step.

What revoke cannot do: recall context their Claude has already read. Tool results
live in their own machine's history.

---

## What to monitor

**`GET /health/collab`** — outside the `/api` prefix, and deliberately *not* part
of readiness, so a Collab problem can never pull an instance out of rotation.

```bash
curl -s https://<api>/health/collab
```

It returns per-route counts, denials, failures, p50/p95/p99, the thresholds it
judged against, and — when something is breached — which one. It returns **503**
when a threshold is breached, with the detail preserved in the body.

**Log lines** — breaches are also written to the process log, so no scraper is
required to notice one:

```
COLLAB ALERT denials [project_context] — 24/40 reads denied — check for a lost grant or a door regression
COLLAB ALERT CLEARED denials:project_context
```

Logged when a breach starts, repeated every 15 minutes while it lasts, once when
it clears.

| Threshold | Fires at |
|---|---|
| Denial ratio | ≥ 40% of reads, minimum 20 samples |
| Failure ratio | ≥ 10% of reads |
| p99 latency | > 2500ms |
| Seq conflicts | ≥ 5 in 15 minutes |

A **denial spike** is the one to look at first: it means a grant was lost, a door
regressed, or someone is probing. **Seq conflicts** should be zero — the desktop
serializes signed requests, so any sustained rate means that queue is broken,
which breaks sync itself and not just Collab.

Alert lines carry a route and counts only — never a project key, member id, path
or any project text.

---

## Known limitations

* **A collaborator has nowhere to talk about the project.** They cannot reach its
  chat room, and they are not teammates, so DMs are unavailable too. Expect this
  to be the first complaint. It is deliberate — widening it needs a consent
  design, not a flag.
* **`project_decisions` search is lexical**, not semantic. A query matches words
  in the title and detail; a synonym will not find it. Ask broadly, then narrow.
* **Revocation is not instant on an open chat stream** — the door verdict is
  cached for 5 seconds. Pre-existing, applies to every chat revocation, and on a
  surface a collaborator cannot reach at all.
* **No notification on revoke.** The collaborator finds out by being refused.
* **Grants do not expire.** They last until someone revokes them.
* **Rate limits**: 60 context reads/min and 20 access changes/min per member.
  A cold Context Rail costs 5 reads.
* **The project must already exist** from synced work before it can be shared.
* **`workDetail` must also be on** or `who_knows_path` and overlaps return
  empty. Commits and the docs are unaffected.

---

## Disabling Collab

```bash
curl -X PATCH https://<api>/api/orgs/current \
  -H "authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"collabMcp": false}'
```

Every member's MCP surface disappears at their next config fetch — the tools stop
being registered at all, on every machine, with no per-device action.

Existing grants are **not deleted**; they simply open nothing while the flag is
off, and resume if it is turned back on. To remove access permanently, revoke the
grants as well.

There is no migration to undo and no data to clean up.
