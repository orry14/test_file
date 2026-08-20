# The collaborator communication gap — design

**Design only. No code written.**

---

## Decision: INSTRUMENT FIRST (Phase D before Phase C)

Build nothing yet. If evidence says it matters, build **Option 1+2 combined**:
a structured *ask*, which the recipient accepts, which unlocks a 1:1 DM.
Not a room, not a scope.

---

## What the code actually says today

| Mechanism | Rule |
|---|---|
| **DM** | `assertDmPair` — self ✗, deactivated ✗, org staff ✓, otherwise **a shared team is required** |
| **Project room** | `assertChannel` — `standing === 'native'` only (G.2); a grant never opens it |
| **Agent DM** | `dmAsAgent(orgId, recipient, text)` — reaches ONE member, bypassing `assertDmPair`, already used for weekly collision heads-ups |
| **Notifications** | `title`/`body` computed **at write time by listeners**. No member-authored free text reaches another member today |
| **What a collaborator sees of a peer** | `peerName` from overlap — a display name. **No email, no directory entry** (`listTeammateIds` excludes them) |

Two findings shape everything below.

**1. The system can already reach both people.** `dmAsAgent` delivers to a single
recipient without any teammate relationship. What is missing is not delivery —
it is a way for a human to say something *back*.

**2. No member-authored free text crosses between members outside chat.** Even
the invite `note` is stored on the grant and never rendered into the
notification. That boundary is currently intact, and any option that carries a
typed message breaks it. This is the real cost, not the plumbing.

## The gap, stated precisely

A collaborator learns *"Sofia Reyes is 180 lines into `src/auth/oauth.ts`"* and
knows **her display name and nothing else** — no email, no directory entry, no
room, no DM. Ropeteam creates the question and provides no way to ask it.

But note what the gap is **not**: in almost every organization these two people
already share Slack, email and a building. Ropeteam does not need to become the
messaging layer for a company that has one. The honest gap is narrower —
*Ropeteam surfaced a collision and then dead-ended* — and the cheapest fix may
be a better handoff, not a new channel.

## Options

### Option 1 — "Ask about this file" (structured nudge)

A collaborator triggers a **structured** notification: *"B asked about
`src/auth/oauth.ts` in project X."* No free text.

| | |
|---|---|
| Authorization | Reuses the overlap door exactly: you may ask only about a file the overlap surface already showed you |
| Initiate / receive | Collaborator → the named peer |
| Consent | None needed — it is a ping, not a channel |
| Revoke | Grant revoked ⇒ overlap gone ⇒ nothing to ask about |
| Chat semantics | **Untouched** — no thread, no membership |
| Transcripts | None |
| New scope | **No** |
| Migration | None (notification kind only) |
| Abuse | Low: no free text; rate-limit per (asker, file, day) |
| Overlap | Rides it directly |

**Fatal alone:** one-way. The recipient has no way to answer, so the product
generates a question it still cannot resolve.

### Option 2 — Restricted 1:1 DM, unlocked by evidence

Extend `assertDmPair` with one branch: a pair may DM **when they have a live
shared-file overlap in a project both can see**.

| | |
|---|---|
| Authorization | Evidence-based, not scope-based: the overlap itself is the credential |
| Initiate / receive | Either side |
| Consent | **Required** — see recommendation; an unconsented DM is unsolicited contact |
| Revoke | Overlap decays (24h window) or grant revoked ⇒ no new messages; existing thread becomes read-only |
| Chat semantics | DM pairing widens for one case; membership rows unchanged |
| Transcripts | **None** — DMs are not transcripts and carry no session data |
| New scope | **No** — it is a person-to-person allowance, not project data |
| Migration | An allowance record; no change to existing threads |
| Abuse | Moderate: real free text. Mitigated by consent + evidence + expiry |
| Overlap | Unlocks only while the overlap is live |

### Option 3 — A separate collaborators channel

A new thread kind, `channel:collab:<orgId>:<projectKey>`, distinct from the
native room.

| | |
|---|---|
| Authorization | New rule, new membership semantics |
| Consent | Native members would be opted into a second room they did not ask for |
| Chat semantics | **Changed** — a second room per project, new unread/inbox/directory behaviour |
| Transcripts | None, but it is a durable group record |
| New scope | Arguably yes |
| Migration | New thread kind, new membership rows |
| Abuse | Highest — a group surface |
| Overlap | Weak link; it is a room, not a response to a collision |

**Rejected.** It is the largest option, changes chat semantics for people who
never asked for it, and recreates in spirit the thing G.2 deliberately closed —
a second room a grant gets you into.

## Recommendation, if built: 1 + 2, in that order

The two options are strongest **combined**, because Option 1 is the consent
mechanism Option 2 needs:

> **B asks about a file → A receives a structured notification → A accepts →
> a 1:1 DM opens between them, scoped to that project and expiring with the overlap.**

This gives every property we want:

* **The collaborator can never initiate a conversation** — only a request.
* **Consent is explicit and belongs to the person being contacted**, who is the
  native member, not the guest.
* **The request carries no free text**, so the un-consented surface stays
  structured and un-abusable.
* **Docs access still does not imply chat access.** Contact is unlocked by an
  accepted request plus live evidence, never by holding a grant.
* **No new room, no new scope, no project-room membership.**

## Should this be built before Phase D?

**No. Instrument first.** Three reasons:

1. **The gap is inferred, not observed.** No real user has hit it — Collab has
   never been used outside our own validation. Building a communication feature
   on a predicted complaint is exactly the discipline the plan applies to Gitea:
   *"instrument the demand before paying for it."*
2. **Communication surfaces are the most abuse-prone thing a product can add**,
   and the hardest to withdraw once shipped. Unwanted contact is a support and
   trust problem, not a bug.
3. **A cheaper mitigation may close most of it.** The overlap already names the
   peer. A *handoff* — "Sofia Reyes · ask her in your usual channel", or
   surfacing her existing org profile where policy allows — costs almost nothing
   and may be all a real user needs. Ropeteam does not have to carry the message
   to close the loop.

Phase D should measure two things specifically:

* how often a reader sees an overlap and then **takes no action within the window**;
* how often the same two people collide **again** on the same file — the
  signature of a conversation that never happened.

If those numbers are small, the gap is theoretical and this design stays on the
shelf. If they are large, this document is the build plan.

## If approved — the details

**UX.** On an overlap row: *"Sofia Reyes · +180 −40 uncommitted · **Ask about
this file**"*. Clicking sends the structured request and shows *"Asked — Sofia
will see this in Ropeteam."* Sofia's bell reads *"B asked about
`src/auth/oauth.ts`"* with **Reply** and **Ignore**. **Reply** opens a normal DM;
**Ignore** is silent — the asker is never told they were declined, which is what
keeps declining cheap.

**Authorization rules.**
1. May ask ⟺ the overlap surface already showed you that peer and that file.
2. May DM ⟺ an accepted request exists **and** the underlying project access is
   still live.
3. Grant revoked, or overlap decayed ⇒ no new messages; the existing thread
   stays readable, because deleting someone's sent words is worse than ending
   the channel.
4. `listTeammateIds` untouched. Project-room access untouched. Staff paths untouched.

**Data model.** One document type — `ROPE_CONTACT_REQUEST`
`{ projectKey, fromId, toId, path, status: 'pending'|'accepted'|'ignored', at }`,
tenant-scoped, TTL-expiring — plus one notification kind. DM threads reuse the
existing thread model unchanged.

**Security / privacy.** No transcripts, no source, no session data. The request
carries a project key and a repo-relative path the asker was already authorized
to see. Rate-limit per (asker, day) and per (asker, recipient). Accepting is
disclosure of willingness to talk, not of anything else. `hideFromPeers` must
suppress the ask entirely — someone who hid should not be reachable through a
side door.

**New scope?** **No.** Contact permission is a person-to-person allowance, and
modelling it as a `ProjectAccessScope` would repeat the exact mistake G.2 fixed:
bundling an unrelated capability into project access. Docs access must not imply
contact any more than it implies chat.

## Phases, if approved

| Phase | Scope |
|---|---|
| **C0** | Ship the **handoff** first: name + "ask in your usual channel". No new mechanism. Measure whether it suffices. |
| **C1** | `ROPE_CONTACT_REQUEST` + the structured ask + notification kind. Still no DM. |
| **C2** | Accept → unlock the DM pair, with expiry and revoke behaviour. |
| **C3** | Rate limits, `hideFromPeers` suppression, abuse reporting. |

C0 is deliberately first, and may be the whole answer.
