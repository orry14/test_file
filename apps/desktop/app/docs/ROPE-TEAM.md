# The Rope Team

*What the team asked for, overlaid on the system that can deliver it.*

---

## The idea in one paragraph

Every team member runs the Ropeteam — the local app that already turns Claude Code activity into a feed of sessions: what you worked on, what you asked for, and how much AI leverage each thing consumed. Shared (with consent, summaries only), those feeds become two things at once: the **context window of Edo's digital twin**, so the twin knows what everyone is working on before anyone says a word — and a **rope-team view**, where the whole team can see where they are, together, in using AI to amplify themselves. Like a climbing rope team: roped in, the strong set anchors for the rest, a slip is caught while it's still small, and nobody falls through the cracks.

---

## What the team said — and what the rope does about it

Aggregating the ~34 responses, three themes clearly rise above the rest. Each one maps to a signal the tracker can already compute from real data — session titles, prompts, per-sub-task spend, timestamps, models, projects.

### 1. Growth (~13 mentions) — the strongest signal by a wide margin

Growth, development, "growth to solve problems." Nearly half the team put this first.

**The overlay:** growth has a token signature — *trajectory of ambition*. Are someone's sessions getting bigger over time? The shift from $0.40 one-question sessions to $455 multi-day builds ("Generate synthetic e-commerce chatbot conversation data") is a visible growth curve nobody has to self-report. The tracker charts it as session depth over time: cost per session, sub-tasks per session, the ratio of quick questions to delegated workstreams. In the twin's mouth: *"Maya's sessions doubled in scope this month — she's moved from asking Claude questions to delegating whole workstreams."*

### 2. Performance (~10 mentions) — almost always paired with growth

Output and quality, "how well people are doing."

**The overlay:** the honest version of this signal is *leverage*, not grades — transcripts can't judge quality, but they can show what AI carried: sessions completed per week, spend distribution across projects, which model carries the load (Opus on hard problems, Haiku for boilerplate is itself a skill signature). One hard rule from the adversarial review: **tokens are a cost, not an achievement.** Spend never appears as a score, low-token wins get celebrated, and usage volume never touches a performance review — the first violation of that is remembered forever.

### 3. Blockers / red flags (~8 mentions) — the most actionable theme

Surfacing what's stuck, "done / doing / blockers." This is the one Edo can concretely intervene on — and it's the most computable theme of all, because **being stuck has a token signature**: repeated sub-task prompts circling the same topic ("still failing," "try again"), cost climbing without closure, a session abandoned and reopened days later under a near-identical title — or the opposite, a rope gone slack: someone's usage flatlining while teammates accelerate.

**The overlay:** this is the rope-team catch. Twin: *"Ana has burned $80 across three sessions on the same deploy error — someone who's touched that pipeline should reach out today."* Growth and Performance are slow curves the app charts; Blockers are the theme where the data supports same-day intervention — which is exactly what a rope team is for.

### The runners-up

- **Planning (~7):** opening prompts *are* plans. Spec-shaped openers correlate with fewer corrective sub-tasks; the twin can surface who plans before prompting.
- **Time / speed (~6):** timestamps give session duration and stall gaps — cross-referenced with the blocker signal to tell background work from a wall.
- **Productivity (~6):** active sessions per day across projects — displayed as context, never as a ranking.
- **Wellness (~5):** notable because it came from several people independently. Handled with the most care of anything here: wellness signals (late-night clusters, sudden silence from someone highly active) compute **locally and display only to the individual**, who chooses whether to share. Edo never receives derived wellness data — only what people send. Care delivered by a surveillance system reads as monitoring wearing a sweater; care chosen by the person is real.

---

## Janaki's answer is the compass

One answer out of 34 described what Edo actually wants rather than a metric: knowing people individually, managing everyone without anyone falling through the cracks, and getting the team talking to each other.

That reframes the whole system: **Growth / Performance / Blockers are the lens, not the destination.** A dashboard that ranks people fails this test. A system that gives Edo a reason to reach out to the right person at the right moment passes it.

Taken seriously, the metaphor maps cleanly:

- **The shared feed is the rope** — tension on a shared line, not surveillance. You feel where everyone is.
- **Top users' sessions are anchors** — a $455 synthetic-data build is a placed anchor: a documented route (prompts, sub-tasks, approach) that a teammate on similar terrain clips into instead of free-climbing.
- **Blocker detection is the belay** — the slip caught while it's still small.
- **The twin is the guide who has walked with every climber** — it knows each person's terrain, style, and history, so every conversation starts already-informed.

**The weekly rhythm** that makes metrics serve relationships:

- **Monday** — the twin briefs Edo: per person, what they climbed last week, one anchor worth sharing, one possible slip. A briefing, not a scorecard.
- **Midweek** — two or three outreaches *because of something specific*: not "how's it going" but "I saw you fought that data pipeline Tuesday — Priya solved almost the same thing last week, want an intro?" The metric buys the specificity; the specificity makes the conversation real.
- **Friday** — the rope view celebrates anchors placed, and the twin quietly flags any rope slack two weeks running, so nobody drifts out of view.

And the meta-rule, because Janaki also named the failure mode: telemetry must never become a substitute for the conversations it exists to trigger. **The twin's primary output is prompts for Edo to go talk to a human** — not answers that make talking unnecessary.

---

## Trust design (non-negotiables)

From the adversarial review, ranked by what would kill adoption:

1. **Secrets local, opt-in, per-session.** Keys, tokens and passwords are stripped on the machine before a turn syncs; conversations that do sync are stored encrypted in the org and nowhere else. Sharing is off by default; every session card gets a "private" toggle — a private session doesn't sync at all — and an editable summary before anything ships. A visible "what left my machine" log.
2. **Edo shares first.** His full feed goes to the team before anyone else is asked to share anything. Asymmetry in his direction, publicly.
3. **No leaderboard, ever.** Each person sees themselves against their own trailing baseline plus an anonymized team distribution. "I'm stuck, pair with me" is a flag you raise — the rope is something you grab, not something that drags you.
4. **Per-viewer twin scoping.** The twin loads only what the person asking is entitled to see: their own data plus team-shared summaries. No cross-employee disclosure laundered through an agent.

---

## How it works

Everything hard is already built — the app parses, dedupes, prices, and clusters locally. The team system is a thin layer on top:

**Local app → shared summaries (Tier 1: titles, descriptions, sub-task summaries, spend — a few hundred bytes/session) + work detail (Tier 1½: repo-relative file paths, org-enabled) + conversations (Tier 2: code included, secrets redacted, encrypted at rest, org-enabled) → team aggregation (one small service) → twin digest (~500 tokens per person per day; all 34 people ≈ 17K tokens — the whole team fits in one context window with room to talk).**

**Roadmap:**

- **v1 — Share summaries** (2–3 weeks): sync client + opt-in + private toggle, distribute to the 34.
- **v2 — Team feed + rope view** (1 month): everyone's leverage side by side; anchors visible. The Growth + Performance lens.
- **v3 — Blocker heuristics + twin integration**: stuck-pattern detection wired into nightly digests. The survey's most actionable ask.
- **v4 — Wellness signals**: local-only inference, individual-first display, separately opted-in.

Each phase ships value alone.

---

*So: the raw team vote is Growth, Performance, Blockers. Weighted toward what Edo said he needs, it's blocker visibility and per-person connection — with growth and performance as what that visibility feeds. The tracker is the instrument; the rope team is why.*
