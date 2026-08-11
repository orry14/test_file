# Ropeteam — brand brief for the ropeteam.ai homepage

Give this file (or the `brand/` folder containing it) to Claude Design. It is deliberately
self-contained — do NOT hand over the app source folder, it still carries the old Napster
branding and would steer the design toward exactly the colors we are removing.

## What Ropeteam is

Ropeteam is an AI team-management OS for engineering teams that build with AI coding tools.
A small desktop app watches each developer's AI-assisted work (Claude Code usage, sessions,
cost) and runs a short daily voice check-in with an AI companion. Managers get a live
dashboard: who's active, what everyone is working on, blockers, wins, AI spend, and the
team's reporting lines — without standup meetings.

The name is a climbing metaphor: a rope team moves together, each person tied in, each
belaying the others.

- Product app: `app.ropeteam.ai` (sign in with email, no password — a 6-digit code)
- This homepage: `ropeteam.ai` (marketing; single page is fine to start)

## Audience and tone

Engineering leaders and founders of small/mid teams. Developer-credible: plain words, short
sentences, no corporate filler, no "revolutionize". Confident and a little warm. The product
watches people's work, so the copy must feel respectful, not surveillance-y — lead with
"fewer meetings, clearer picture", never "monitor your employees".

## Homepage structure (suggested)

1. Hero: one-line promise + subline + CTA "Sign in" → https://app.ropeteam.ai and a
   secondary "Get the desktop app" (link can be `#` for now).
2. Three-up: Daily check-in call (AI companion, 3 minutes, no meeting) · Live team picture
   (activity, blockers, wins) · AI spend visibility (cost per person/project/model).
3. How it works: install desktop app → it syncs your AI work → check in by voice each
   morning → your lead sees the rolled-up picture.
4. Trust block: data stays in your org; teammates see their own data, leads see their teams;
   passwordless sign-in.
5. Footer: © Ropeteam, links to app, privacy/terms placeholders.

## Colors — the whole point

**Do NOT use (old Napster identity, being removed):**
- `#dd52cb` ("napster pink") and any magenta/pink accent family
- The Napster "N" mark (`napster-n-mark.svg`) — do not recreate anything resembling it
- Avantt (the current font) — it is licensed to the old company; do not reference it

**Direction for the new identity (propose within this, then we lock it):**
- Dark-first. The product dashboard is a dense dark UI; the homepage should feel like the
  same world.
- One strong accent drawn from the climbing/rope metaphor — safety orange, carabiner red, or
  alpine teal all plausible. Avoid pink/magenta entirely. Avoid generic SaaS blue/purple
  gradients.
- Neutral base: near-black backgrounds, warm gray text, high contrast, WCAG AA minimum.
- Typography: a free, self-hostable face — Inter, Geist, or similar for UI/body; optionally
  a distinctive display face for the wordmark. No Google-hosted fonts at runtime if easy to
  self-host.
- Logo: a simple wordmark "ropeteam" is enough for v1; if a mark is proposed, rope/knot/
  figure-eight territory — never an "N", never a music note.

## Practical requirements

- Pure static HTML/CSS (or a single-file page) — it will deploy on Vercel next to the app.
- Responsive; the hero must read on a phone.
- Include a favicon and an og:image placeholder in the new palette.
- Title: "Ropeteam — the AI team OS". Do not use the old wordmark "Lead" anywhere.
- No stock photos of climbers; abstract rope/knot line-art is fine.

## Once a palette is chosen

The app itself must adopt it too. The old values to replace live in the UI repo at
`app/src/index.css` (the `#dd52cb` accent token and the `.napster-bg` class), the sidebar and
login mark (`src/components/Layout/Sidebar.tsx`, `src/pages/Login/Login.tsx`, and
`public/napster-n-mark.svg`), and the Avantt font files under `public/fonts/avantt/` (also
duplicated in the desktop repo under `web/public/fonts/avantt/`). Deliver the chosen palette
as CSS custom properties and I'll thread it through the app.
