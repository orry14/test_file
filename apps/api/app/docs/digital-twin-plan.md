# Lead — Communications Workstream Plan (Omniagent · Chat · Call)

> **Workstream boundary.** The Lead platform (PRD v0.3) is split across the team.
> **This plan covers ONLY our slice: everything Omniagent-related and all chat +
> call communications.** Team creation, the manager dashboard (§11), and external
> integrations (§9) are owned by other members — we consume/expose APIs at the
> boundary (see §10) and never build their surfaces.
>
> **Scope guard:** built natively in **team-management-api** (NestJS) and
> **team-management-ui** (`lead-ui`, React/Vite). Reuses the **Napster Omniagent
> platform** (Companion API / digital-twin-sdk) directly over HTTP as an external
> dependency. **No connect-api coupling** — patterns may be copied in, never linked.

## 1. What our slice delivers (mapped to the PRD)

| #   | Capability                                                                                                                                                  | PRD ids                    | PRD tier |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | -------- |
| 1   | **The twin** — conversational agent (leader persona + Claude) on Omniagent                                                                                  | FR-1.1–1.4                 | V1       |
| 2   | **Text chat** with the twin + persisted history (unified thread)                                                                                            | FR-4.2, FR-1.3             | V1       |
| 3   | **Daily check-in** as a twin conversation (~15 min, end-of-day)                                                                                             | FR-2.1, FR-2.3             | V1       |
| 4   | **Basic AI summaries** of check-ins/conversations (exposed to dashboard team)                                                                               | AUT-3 (subset)             | V1       |
| 5   | **Twin-output feedback** — thumbs up/down on every twin reply                                                                                               | AIQ-5/6                    | V1       |
| 6   | **Task/action-item extraction** from conversations — suggest → confirm → create; **dismissal memory** (rejected items never resurface, content-hash de-dup) | AUT-1/2, AIQ-8             | V1.5     |
| 7   | **Blocker detection** in check-ins → exposed via API to dashboard/alerts                                                                                    | FR-2.1, ALR-1 feed         | V1.5     |
| 8   | **Voice/video call** — talking-head avatar, lip-synced; ask by voice; both sides mirrored into the same chat thread                                         | FR-6.1, FR-6.3, FR-2.5     | V2       |
| 9   | **Twin from photo** — avatar generated from an uploaded photo                                                                                               | FR-3.5 adjacent            | V2       |
| 10  | **Proactive outreach** — twin initiates a message/call, can carry an assignment ("help Saju with the React memory leak")                                    | FR-5.1/5.2, FR-6.2         | V2       |
| 11  | **Manager comms layer** — Slack-like roster (managers pinned), floating "Talk with Manager / Help" widget on every page, **calls survive page navigation**  | FR-4.2, §12-NTF-5 adjacent | V1.5–V2  |
| 12  | **Voice check-in** — do the end-of-day update by talking                                                                                                    | FR-6.3                     | V2       |

**Explicitly NOT ours:** manager dashboard widgets (§11/DSH-x), team creation/roster
admin, Jira/GitHub/Slack ingestion (INT-x), notification channels beyond in-app
(NTF-2/3/4), team-health analytics (AN-x), knowledge-graph/hub storage (KG/KH — we
_emit_ signals to it and _consume_ routing results, we don't build it).

## 2. Architecture

```
team-management-ui (React)               team-management-api (NestJS)             Napster platform
──────────────────────────               ────────────────────────────            ────────────────
TwinChatPanel / CheckInFlow ── REST ──►  twin-chat module ─┐
TwinVideoCall / HelpWidget  ── REST ──►  twins module      │─► OmniagentClient ─HTTP─► Companion API
TaskSuggestions             ── REST ──►  tasks module     ─┘        │                  (agents, avatars,
                                                                    ▼                   connections, sessions)
                                                          Cosmos (single container,
                                                           type-tagged docs)
                              ▲
   dashboard team ── consumes ┘  (status/summaries/blockers/suggestions APIs — §10)
```

- **The API key never reaches the browser.** Call connections are minted
  server-side (`POST /public/agents/{agentId}/connections` with `X-Api-Key`).
- All persistence follows the existing **single-container, `type`-tagged** Cosmos
  model; every repository ships an in-memory contract + `.cosmos.ts` override,
  exactly like `users`.
- Config: non-secret under `twinPlatform` in `src/config/coder.json` (gitignored);
  `TWIN_PLATFORM_API_KEY` from env. `isTwinPlatformConfigured()` on `AppConfigService`.

## 3. The twin model — leader-first, member-twins as extension

**PRD conflict to resolve with Edo:** the PRD's V1 has **one twin — the leader's**
(Edo + Claude); members talk _to it_. Our earlier discussion wanted a twin **per
member**. The architecture below supports both (a `twin` row per agent); we
**sequence leader-twin first** (matches the locked V1) and treat member-twins as a
flagged extension pending Edo's sign-off (PRD provenance rule).

- **Phase L (leader twin):** one Omniagent agent, persona = Edo. Every member's
  thread is with this twin. Check-ins, summaries, task extraction all run here.
- **Phase M (member twins, needs sign-off):** each member may provision their own
  twin from their photo; roster lets anyone chat/call any twin. Same code paths —
  just N `twin` rows instead of 1.

## 4. Data model (Cosmos, single container — all `type`-tagged)

### `twin`

```ts
{
  id: string;              // leader twin: 'leader'; member twin: memberId
  type: 'twin';
  pk: string;              // = id
  ownerUserId: string;     // whose persona/photo this is
  agentId?: string;        // Omniagent agent id
  avatarId?: string;       // platform avatar id (photo pipeline)
  videoLoopUrl?: string;   // idle talking-head loop
  status: 'none' | 'generating' | 'ready' | 'failed';
  sourcePhotoRef?: string;
  createdAt: string; readyAt?: string;
}
```

### `twin_message` — one per turn, unified thread

```ts
{
  id: string;              // uuid
  type: 'twin_message';
  pk: string;              // = threadKey = `${twinId}:${memberId}`
  twinId: string; memberId: string;
  role: 'user' | 'twin';
  text: string;
  via: 'chat' | 'voice';   // typed vs spoken — SAME thread either way
  kind?: 'checkin' | 'free';  // check-in turns are taggable for summaries
  feedback?: 'up' | 'down';   // AIQ-5 thumbs, patchable after the fact
  createdAt: string;
}
```

Live calls run on Omniagent Sessions; finalized turns are mirrored into
`twin_message` so reloads never need a platform round-trip.

### `checkin` — one per member per day

```ts
{
  id: string;              // `${memberId}:${yyyy-mm-dd}`
  type: 'checkin';
  pk: string;              // = memberId
  memberId: string; date: string;
  status: 'pending' | 'in_progress' | 'completed' | 'missed';
  summary?: string;        // AI-generated (AUT-3) — what the dashboard reads
  blockers: { text: string; detectedAt: string }[];
  completedVia?: 'chat' | 'voice';
  startedAt?: string; completedAt?: string;
}
```

This doc is the **contract with the dashboard team** (their DSH-5 "36 + what each
is on" reads it). Instruments SM-1 (completion) and SM-4 (blocker latency) for free.

### `task_suggestion` — the "add this as a task?" card

```ts
{
  id: string;              // uuid
  type: 'task_suggestion';
  pk: string;              // = memberId
  memberId: string;
  contentHash: string;     // hash of normalized(title+description) — dedup key
  title: string; description?: string;
  suggestedAssigneeId?: string; suggestedDueDate?: string;
  state: 'pending' | 'added' | 'dismissed';
  sourceMessageId?: string;
  createdAt: string; resolvedAt?: string;
}
```

**Dismissal memory:** before surfacing, check `contentHash` against `added`/
`dismissed` rows → drop silently. Only `pending` renders. Human-in-the-loop per
AIQ-8: the twin _never_ auto-creates a task.

### `task`

```ts
{
  id: string; type: 'task'; pk: string /* = memberId */;
  memberId: string; title: string; description?: string;
  assigneeId?: string; dueDate?: string;
  status: 'open' | 'done';
  createdFromSuggestionId?: string; createdAt: string;
}
```

Owned here for now; if the dashboard/integration team stands up a shared task
store, we swap the repository and keep the API.

## 5. New NestJS modules

| Module                               | Responsibility                                                 |
| ------------------------------------ | -------------------------------------------------------------- |
| `modules/twins`                      | Twin rows, provisioning from photo, connection minting         |
| `modules/twin-chat`                  | Threads, messages, check-in orchestration, summaries, feedback |
| `modules/tasks`                      | Tasks + suggestion lifecycle + dismissal dedup                 |
| `common/clients/omniagent.client.ts` | HTTP client: agents · avatars · connections · sessions · tools |

Each mirrors `users`: module/controller/service/repository(+cosmos)/types/dto.

## 6. REST surface (ours)

```
# twin
POST   /twins/:twinId/provision            # photo → avatar → agent (admin/self)
GET    /twins/:twinId                       # status + avatar refs
POST   /twins/:twinId/connections           # mint call connection (server-side key)

# conversation (threadKey = twin × member; leader twin default)
POST   /twins/:twinId/messages              # send text, get twin reply
GET    /twins/:twinId/messages              # thread history (paged)
PATCH  /messages/:id/feedback               # thumbs up/down (AIQ-5)

# check-in
POST   /checkins/start                      # opens today's check-in conversation
POST   /checkins/:id/complete               # finalize → summary + blockers extracted
GET    /checkins?memberId=&date=            # dashboard team reads this

# tasks & suggestions
GET    /task-suggestions?memberId=          # pending action items
POST   /tasks/from-suggestion/:id           # accept → create task
POST   /task-suggestions/:id/dismiss        # reject → hidden forever
GET    /tasks?memberId=
```

All JWT-guarded; access = self or admin (existing guard + roles).

## 7. UI (lead-ui) — ours

- **TwinChatPanel** — thread + composer; check-in mode banner; thumbs on twin
  replies. Redux slice `twinChat`. One thread per (twin, member) — the roster page
  and the help widget render the _same_ thread.
- **CheckInFlow** — end-of-day entry point ("Do your check-in") driving a
  `kind: 'checkin'` conversation; completion state visible.
- **TwinVideoCall** — mounts the Omniagent web avatar with the minted token;
  finalized voice turns appear in the chat thread live.
- **TaskSuggestions** — pending action-item cards (Add / No need).
- **TwinSetup** — provision from profile photo (`user.avatarDataUrl`) or a fresh
  higher-res upload; `generating / ready / failed`.
- **TeamRosterPage** — Slack-like list, managers pinned on top (all, if several);
  click → chat or call. _(Roster data comes from the team module the other members
  are building; we render comms affordances on top.)_
- **ManagerHelpWidget** — fixed floating launcher on **every page**; one manager →
  opens thread; several → picker; chat inline or escalate to call.
- **Call persistence** — widget + active-call surface mount in the **root layout,
  outside the router outlet**; call state in a Redux `call` slice; mini call-bar
  while navigating; WebRTC never unmounts on route change. Hard reload (F5) is out
  of scope — guard with a `beforeunload` "leave call?" prompt.
- **Proactive outreach (inbound)** — the widget doubles as the receiver: an
  incoming twin message/call request surfaces as a badge/ring on the launcher.

## 8. Build phases (our workstream only)

> **Precondition:** pull the other members' team-creation/dashboard work first —
> the roster and manager flag attach to _their_ team model.

| Phase                                 | Deliverable                                                                                         | PRD tier                                       |
| ------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| **1. Foundations**                    | Cosmos docs + repos (twin, twin_message, checkin, task, task_suggestion), DTOs, in-memory tests     | V1                                             |
| **2. Omniagent client + leader twin** | `omniagent.client.ts`; provision the **leader** twin (persona, no photo pipeline yet)               | V1                                             |
| **3. Text chat**                      | messages endpoints + history + TwinChatPanel + feedback thumbs                                      | V1                                             |
| **4. Daily check-in + summaries**     | CheckInFlow, `checkin` doc, AI summary + blocker extraction, `GET /checkins` for the dashboard team | V1 ✅ (their first deliverable feeds off this) |
| **5. Task extraction**                | `create_task` tool, suggestions, dismissal dedup, TaskSuggestions UI                                | V1.5                                           |
| **6. Photo → avatar**                 | avatar pipeline in provisioning; TwinSetup UI                                                       | V2                                             |
| **7. Voice/video calls**              | server-minted connections, TwinVideoCall, voice-turn mirroring, voice check-in                      | V2                                             |
| **8. Comms shell**                    | TeamRosterPage comms layer, ManagerHelpWidget, navigation-proof calls                               | V1.5–V2                                        |
| **9. Proactive outreach**             | twin-initiated messages/calls with assignments; inbound surfacing in the widget                     | V2                                             |
| **10. Member twins**                  | per-member twin provisioning + roster-wide chat/call — **gated on Edo sign-off (§3)**               | beyond PRD                                     |

Phases 1–4 = the PRD's locked V1 slice of our workstream. 5 → V1.5. 6–9 → V2.

## 9. Decisions needed (blocking specific phases)

1. **Member twins (Phase 10)** — validate twin-per-member with Edo; PRD V1/V2 only has leader/manager twins. _(Blocks 10 only.)_
2. **Packaging (NFR-6)** — the PRD's packaging language does not apply: "napps" are a separate Napster product unrelated to the avatar API this product consumes. We're standalone NestJS+React calling the avatar API directly. _(Blocks nothing today.)_
3. **Privacy sign-off (§16 / open Q3)** — gates storing real member data; voice recording needs consent (SEC-8). _(Blocks 7 on real users.)_
4. **Widget corner** — bottom-right (original) vs bottom-left (later mention). _(Blocks 8; trivial.)_
5. **Photo source** — is 256px `avatarDataUrl` enough for avatar generation, or require a dedicated upload? Recommendation: dedicated upload. _(Blocks 6.)_

## 10. Boundary contracts with the other members

**We expose →** `GET /checkins` (status/summary/blockers per member per day),
`GET /task-suggestions`, `GET /tasks` — the dashboard reads these for DSH-5,
pending-actions, and blocker feeds. Shapes in §4 are the contract; version behind
`/api`.

**We consume ←** the team module (members, manager flag/assignment, roster) from
the team-creation work; integration signals (Jira/GitHub pre-fill for FR-2.4) if/
when their ingestion lands — check-in pre-fill is _their_ data through _our_
conversation.

**Deliberately deferred to them/later:** notification channels beyond in-app,
knowledge-graph storage & expertise routing (we emit blocker/solve signals into
whatever store they define), analytics, eval harness (we ship the thumbs data it
will need).
