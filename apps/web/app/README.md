# Lead — Leadership OS (Phase 1)

An AI-powered leadership & team-management operating system built around a **digital twin of the leader**. Phase 1 delivers the core surfaces: a role-gated login, the manager's team overview, the team member's personal view, and the daily twin check-in.

## Tech stack

- **Vite 6** + **React 18** + **TypeScript** (SPA)
- **React Router v7** — lazy-loaded pages, role-based route guards
- **Redux Toolkit** + Reselect — typed store (`useAppSelector` / `useAppDispatch`)
- **Tailwind CSS v4** + the Napster design system (`src/index.css`, Avantt/Inter type)
- **lucide-react** icons, **clsx** for conditional classes

## Getting started

```bash
npm install
npm run dev      # http://localhost:5175
npm run build    # typecheck + production build
npm run preview  # serve the production build
```

## Signing in

Auth is **mocked** for Phase 1 (no backend yet). On the login screen use the quick-login shortcuts:

- **Manager** (Edo Segal) → the team Overview
- **Team member** (Ava Thompson) → their personal "My day" view

Or type any email — `edo@napster.com` resolves to the manager, anything else to a member. Role is determined once at login and drives the whole app.

## Pages

| Route | Page | Who | What |
|---|---|---|---|
| `/login` | Login | everyone | Auth entry + role determination |
| `/overview` | Overview | manager | The 36-person team grid (photo · name · status · current task) |
| `/me` | My day | member | Own work, AI action items, collaborators |
| `/twin` | Twin | member | Daily end-of-day check-in chat with the leader's twin |
| `/` | — | — | Redirects to each role's home |

`/` redirects by role; unknown routes render a 404. Members can't reach `/overview`; managers can't reach `/twin` (they are the twin's subject).

## Project structure

```
src/
├── pages/            Overview · MyDay · Twin · Login · NotFound
├── components/       Layout (Sidebar, TopBar) · Auth · Dashboard · MyDay · CheckIn · Feedback
├── store/            Redux store + slices (user, team)
├── services/         mockAuth, authStorage (swap for real OIDC/API)
├── data/             mock datasets (team, member, twin engine)
├── router/           route definitions + guards
└── types/            domain models
```

## Notes for production

Phase 1 uses mocks at clearly isolated seams — replacing these is the main path to production:

- **Auth** — `src/services/mockAuth.ts` + `authStorage.ts` → real OIDC (the connect baseline uses `oidc-client-ts`). Route guards and role selectors stay as-is.
- **Data** — `src/data/*` → the ingest/API layer (Jira/GitHub/Slack + check-ins). Status is auto-ingested by design, never self-reported.
- **Twin** — `src/data/twinEngine.ts` is a scripted stand-in for the conversational model.

Framing constraint from the PRD: this is **scaffolding, not surveillance** — metrics reflect process and team health, never individual productivity scores.

Deployed from the monorepo — Vercel root directory is `apps/web/app`; see CUTOVER.md at the repo root.
