# Ropeteam — How It Works (flows, scenarios, access model, security)

_Last updated: July 17, 2026. Covers the desktop app (this repo), the backend
(`team-management-api`), and the manager web (`team-management-ui`)._

---

## 1. The three parts

```
┌─────────────────┐   signed sync / calls    ┌──────────────────────┐   JWT reads    ┌───────────────────┐
│  Desktop app     │ ───────────────────────▶ │  team-management-api  │ ◀───────────── │  Manager web (UI)  │
│  (Electron)      │ ◀─────────────────────── │  (NestJS + Cosmos)    │                │  (React)           │
└─────────────────┘   tokens / config / role  └──────────────────────┘                └───────────────────┘
                                                    │  server-to-server
                                                    ▼
                                             Napster Omniagent platform
                                             (avatar calls, tools, knowledge)
```

- **Desktop app** — tracks each developer's Claude Code usage locally, runs the
  daily check-in call with Edo (avatar), syncs Tier-1 summaries to the backend.
- **Backend** — single source of truth: users, teams, roles, snapshots,
  check-ins, transcripts. Also provisions each member's Napster omniagent.
- **Web** — login, dashboards, and the admin panel (teams + roles) that drives
  access everywhere.

---

## 2. First launch / onboarding (desktop)

| Scenario | What happens |
|---|---|
| Fresh install, never enrolled | Full-screen onboarding: work email → 6-digit OTP (segmented boxes, auto-submit) → the app mints and redeems a one-time enrollment token invisibly → device key bound. Zero keys/URLs to paste. |
| "Have an enrollment token?" | Fallback link on the gate for admin-mediated enrollment (e.g. broken email). |
| Already enrolled on this Mac | Straight into the app. Identity lives in `~/Library/Application Support/ropeteam/` (device key, memberId), shared between dev runs and the installed DMG. |
| Email not on the roster | Clear error — an admin must invite them first (web → Roles/Teams, or seed). |

After enrollment the app auto-pulls: shared companion config (Napster keys —
never entered by users), the member's roster name, and the team-wide history
start date. Display name resolution: Settings override → roster → Claude
account (`~/.claude.json`) → email → OS username.

**Enrollment is mandatory** — the app is unusable until the device is enrolled.

---

## 3. The daily check-in call (Edo)

Primary path (enrolled + backend reachable) — the **omniagent flow**:

1. Member clicks the floating Edo bot → **Start check-in**.
2. App sends a device-signed `POST /api/ropeteam/call-session`.
3. Backend lazily provisions (first time) the member's **own agent**:
   shared Edo companion + **their own knowledge base** + shared tools —
   then mints a WebRTC token (`POST /public/agents/{agentId}/connections`).
   The Napster API key **never leaves the server**.
4. SDK joins with the token: avatar photo → smooth fade → live avatar video
   (no black frames, no SDK border). Edo **speaks first** (greeting primed
   when the session reports live).
5. During the call, Edo can use tools (server→server webhooks):
   - `get_member_context` — the member's live brief (current work, recent
     check-ins, open blockers) fresh from the DB.
   - `save_checkin` — writes the structured check-in (done/today/blockers/
     wins) directly at the end of the call.
   Knowledge retrieval hits the member's own KB (rolling digests: profile,
   activity, check-in history — regenerated from the DB, synced on new calls
   + nightly).
6. Hang-up: UI returns instantly; in the background the transcript + recap are
   persisted and synced, and the app adopts the tool-saved check-in
   (`POST /my-checkins`) — recap parsing is the fallback if the tool didn't
   fire. Nothing is ever lost.

Fallback path (not enrolled, or backend down): direct companion connection
using the config bundled in the app. The call works identically for the user,
but without tools/knowledge/cross-session memory.

Config changes (companion, voice, tools) are made **centrally** (backend
config). Every member's agent **auto-migrates on their next call** — the
knowledge base is preserved; a failed migration keeps the old agent working.
Voice: unset = the companion's own voice.

---

## 4. Roles & teams — the access model

Roles come **only from the web admin panel**; no client hardcodes any role
logic.

- **Admin** — panel-wide role (set on web → Roles, "Make platform admin").
  Sees *everything*, team membership irrelevant. Bootstrap admins come from a
  config allowlist; they promote others.
- **Manager / Member** — **per-team** roles (web → Roles, per-team dropdown).
  Meaningful only inside that team.

### Team view scenarios (identical rules, app Team tab & web Team analytics)

| You are | Team dropdown | Selecting a team shows |
|---|---|---|
| Admin (even on no team) | **All** + every team | All = everyone using the app; team = that team's members' analytics |
| Manager of A, member of B | A + B (your assigned teams) | A → all of A's members; B → **your own card only** |
| Plain member with team(s) | your assigned teams | your own card in each |
| Member, no team | no browser | plain own-card view |

**Scope is enforced server-side** — the snapshot a non-admin receives only
ever contains members of teams they *manage*, plus themselves. The dropdown
narrows within that; it can never widen it. Per-member drill-down is fenced
the same way (403 outside your scope).

**Propagation:** change a role/team on the web → the app picks it up on its
own (role poll ~60s, snapshot poll ~30s). No reinstall, no restart.

---

## 5. Data sync (desktop → backend)

Everything leaves the machine as an **Ed25519-signed envelope** (device key,
content hash, monotonic sequence anti-replay, 5-min clock-skew window), logged
locally in an audit file ("what left my machine").

| Payload | Cadence | Contents |
|---|---|---|
| Heartbeat | ~45 s | live session status + hourly token trail (full series since the team start date once per run, last-48h incremental after; server merges by hour) |
| Batch | ~3 min | session summaries (titles/AI summaries/spend), check-ins, judgment signals |
| Check-in call | immediately on hang-up | transcript + recap (the deliberate Tier-1 exception — the member's own recorded standup) |
| Session transcript | after the session goes idle | conversation turns, code included, secrets redacted — only where the org enables transcript sync; stored encrypted at rest |

Team-wide history start date (`historyFrom`, currently **2026-07-14**) is set
centrally; every member backfills from the same day regardless of when they
install. Activity before it never leaves any machine.

Privacy: anything that looks like a secret — keys, tokens, passwords — is
stripped on this machine before a turn syncs. Conversations sync only where the
org enables transcript sync, are stored encrypted, and an expanded conversation
is readable by the member's team and project co-members (org-configurable) —
titles and summaries keep their wider scope. Sessions marked private never
sync, and sessions from before the member accepted transcript sync on a device
are never uploaded.

---

## 6. Web pages

| Page | Who | What |
|---|---|---|
| Overview | admins + managers | roster-based team overview |
| **Team analytics** | admins, managers, **any member on a team** | the card wall: live session, per-day activity graph (day selector), usage windows; 60s auto-refresh with freshness label |
| **Roles** | admins + managers | platform-admin toggle (admins only, never self) + per-team Manager/Member dropdowns + invites |
| Teams | admins | create teams, add members |
| Member dashboard | scope-gated | profile, activity, **check-in call transcripts** (expandable) |

---

## 7. Security model (who can call what)

| Surface | Protection |
|---|---|
| All normal API routes | **JWT** (global guard; web login = email + OTP) + server-side role/team scoping on the data itself |
| Desktop routes (`/sync`, `/call-session`, `/me/role`, `/my-teams`, `/my-checkins`, `/team-snapshot`, `/companion-config`) | **Device signature** (Ed25519 + anti-replay). The app never stores a JWT — OTP is used once at enrollment, then discarded. |
| Napster tool webhooks (`/tools/*`) | static `x-rope-tool-key` secret, constant-time compare, disabled when unset |
| Knowledge-base file serving (`/kb-files/*`) | expiring HMAC capability URLs (1 h) |
| `/auth/*` (OTP) | public by necessity; rate-throttled; OTPs stored hashed with attempt limits |
| `/enroll` | the one-time enrollment token *is* the credential (24 h, single use) |

Key handling: the Napster platform key lives only on the server (env/config).
The copy bundled in the DMG exists solely for the un-enrolled fallback and can
be emptied once the team is fully enrolled.

---

## 8. Operations quick reference

- **Environments**: the app's Settings has an Environment dropdown
  (local / development / stage / production) mapping to the API hosts; the
  team default ships in the bundled config.
- **Change companion / voice / tools / history date**: backend config
  (`coder.json` locally, Azure App Configuration hosted) → restart →
  agents auto-migrate; the app refreshes its cached copy on next launch.
- **Reset one member's agent** (hard): `POST /api/ropeteam/admin/reprovision`
  (admin JWT) — fresh agent + KB; KB refills from the DB within a minute.
- **Register the tools once per environment**: `pnpm napster:functions`
  (needs the API's public URL), put the printed ids in config.
- **DMG install** (unsigned/ad-hoc build): drag to Applications, then
  `xattr -cr /Applications/Ropeteam.app` once; allow the microphone once.
  A Developer ID certificate removes both steps (recommended before wide
  rollout).
