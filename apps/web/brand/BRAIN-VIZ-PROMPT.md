# Team Brain — Claude Design prompt

Paste the block below into Claude Design (same project, so it inherits the app mock's tokens).
It describes the "team brain" screen: the org rendered as a living brain of member nodes, wired
by real activity. The reference vibe is a brain silhouette packed with circular avatar nodes and
glowing connection paths — but in Ropeteam's palette, not red.

---

Design a full-screen "Team Brain" view for Ropeteam, an AI team OS. Dark UI: background #06070F,
text #EEF0F8, secondary #9BA2BC, muted #5E657E, accent #4E6BFF (CSS var --accent), belay/blocked
#FF6B6B, success #7FD1AE, purple #A87BE8, amber #E0A83E. Font Geist; numbers in Geist Mono.
Cards are rgba(255,255,255,0.03-0.05) with 1px rgba(255,255,255,0.08) borders, radius 12-16px.
It must feel like the same product as the existing Ropeteam app mock (rail + topbar chrome stays).

THE CENTERPIECE: a brain-shaped field (side profile, subtle 1px outline glow) densely packed with
small circular nodes — one node per team member, laid out organically inside the silhouette.
- Node = member avatar in a circle (fallback: initials on a dark disc). 18-28px.
- Node brightness/size scales with that member's activity today (AI sessions, tokens, check-ins).
  Idle members dim to 25% opacity; the brain literally lights up where work happens.
- Blocked members pulse with a #FF6B6B ring and a soft red glow — they should be findable in
  under a second.
- Members currently in a session get a thin accent ring.
- CONNECTIONS: curved, dashed, slowly-animated beams between nodes that share activity — same
  project, reviewer/author pairs, check-in mentions, same blocker. Color the beam by signal type:
  accent #4E6BFF = same project, #A87BE8 = code collaboration, #E0A83E = communication, #FF6B6B =
  shared blocker. Beams glow softly; density stays readable (cap ~40 visible, strongest first).
- Hovering a node highlights its beams and dims the rest; a small card pops with name, role,
  today's summary line, spend, and a "view member" link.

CHROME AROUND IT:
- Top-left: mono uppercase accent eyebrow "TEAM BRAIN", then "Where the work is happening." and
  a muted meta line (org name · N members · live).
- Top-right: pill filter row — scope (Whole org / per team / per project), signal type toggles
  (Projects, Code, Comms, Blockers), time window (Today / Week / Month).
- Bottom-left: a legend card mapping beam colors and node states.
- Bottom-right: three stat tiles — Active now, Need a belay (red), AI spend today (mono).
- Empty/low-data state: the brain outline with faint dot placeholders and the line "The brain
  fills in as your team works — install the desktop app to light it up."

MOTION: nodes drift almost imperceptibly (2-3px, slow); beams travel their dashes; everything
respects prefers-reduced-motion. No physics chaos — calm, observatory feel.

Make it one screen inside the existing app shell, desktop-first, 1240px content width.

---

## Data the app can feed it today (for the implementation pass)

- `GET /api/ropeteam/team-snapshot` — per member: status (active/idle/away), live session,
  today's windows (tokens, cost, requests), open blockers, check-in state.
- Sessions carry `project` names → "same project" edges.
- Check-in calls + blockers → comms and shared-blocker edges.
- Reporting lines (managerId) → optional faint structural edges.

Rendering: SVG or canvas inside a React component; nodes positioned by a seeded force layout
clipped to a brain-outline path so it stays stable between reloads.
