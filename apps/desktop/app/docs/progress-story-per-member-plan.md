# Progress Story — per-member generation plan

Move Individual Progress Story generation **off the single shared Anthropic key**
and onto **each member's own Claude Code CLI** (their subscription), while keeping
that generation **invisible to the member's tracked activity/token/session metrics**.

Status: **plan agreed, not yet built.** No code written.

---

## Goal & the constraint that shaped it

- **Goal:** stop using one raw Anthropic key (`storyApiKey` in coder) for every
  story. Generate each member's story through *their* Claude.
- **Hard finding (verified):** the Anthropic Messages API **rejects** Claude Code
  subscription/OAuth tokens (`"OAuth authentication is currently not supported"`,
  feature request closed *not planned*), and a Claude subscription includes **no
  API credits**. So "bill it to their Claude" is only possible by **invoking the
  Claude Code CLI locally** on the member's machine — not by calling the API "as
  them."
- **The conflict this creates:** running the CLI to write a story *is* a Claude
  session that spends their tokens — exactly the data our tracker harvests from
  `~/.claude/projects/*.jsonl`. So by default it **would** inflate their metrics.
  - **Resolution (agreed):** generate from a **dedicated scratch working
    directory** and teach the tracker to **skip that one project**. Auth uses the
    member's normal login (default config dir + keychain — no isolation
    headaches); the only special case is one ignored directory.

---

## Architecture — generation decoupled from viewing

Today generation runs **server-side on the viewer's (manager's) request**. To bill
the *member's* Claude, generation must run where the member's credential lives —
their machine. The manager then only ever **reads a cached** narrative.

```
Member's desktop                          Server (NestJS)            Manager
────────────────                          ───────────────            ───────
on refresh tick (like titler):
  1. new activity since last story?  ───► GET evidence (self)
       (hasActivitySince gate)            server runs buildEvidence,
                                          returns finished text
  2. on idle/session-end, run:
       claude -p "<story prompt>"
       · cwd = <userData>/story-scratch  ◄── excluded from tracker
       · --model <pinned>, clean context
       · member's normal login (sub)
  3. push narrative  ───────────────────► POST /ropeteam/story/push
                                          (device-signature auth)
                                          cache per (member, window)
                                                    ▲
                                          GET cached story ──────────► views (read-only)
```

---

## Agreed decisions

1. **Evidence assembly — server provides.** The desktop fetches its own finished
   evidence text from the server (server runs the existing `buildEvidence`), then
   pipes it into `claude -p`.
   - *Why:* one copy of the logic (no client/server drift), and the server holds
     inputs the laptop doesn't — **check-ins, recorded standup recaps, and
     server-computed signals** (closure rate, climb stage, divergence). A
     laptop-built block would be missing half its inputs.

2. **Generation location — member's laptop, via local Claude Code CLI.** Billed to
   their subscription. No raw key.

3. **Metric exclusion — scratch-cwd + tracker ignore rule.** Generation runs from
   a fixed disposable cwd under electron `userData`; `dataReader` skips that
   project so its sessions/tokens/activity never enter the snapshot.

4. **Proactive generation — yes.** Fires on **session-end / idle**, gated by
   **new activity since last story** (`hasActivitySince`) and **throttled**. No
   new work → generates nothing → no cost. Keeps stories fresh so the staleness
   label below is an edge case.
   - Speculative-spend risk (a story no manager reads) is accepted as small and
     bounded. An on-demand "nudge queue" is a *later* option, not v1.

5. **Offline / not-yet-generated — show last story + staleness label.**
   - Has a cached story → show it, labeled *"Generated <date> · newer activity not
     yet reflected"* (label only when `lastActivity > createdAt`).
   - Never generated → *"No story generated yet."*
   - This graceful degradation means we do **not** need the shared key as a
     fallback for the common case.

6. **Shared coder key — kept one rollout cycle, then removed.** `StoryLlmClient` +
   `storyApiKey` stay wired as insurance until real members reliably generate,
   then deleted (a one-line config change). **Do not remove the key before the
   laptop path is proven.**

---

## Uniformity — known, accepted tradeoff

The shared key pinned one model (`claude-opus-4-8`) for everyone → uniform by
construction. Per-member Claude breaks that:

- **Model differs per member** (subscription tier / local `settings.json`
  override) — mitigated by pinning `claude -p --model <fixed>`, **but** capped by
  the member's plan (a Pro seat may not run the pinned model), so uniform voice
  **cannot be fully guaranteed**.
- **CLI version drift** across members.
- **Local memory/config bleed** (`~/.claude/CLAUDE.md`, settings) — mitigated by
  running with clean/isolated settings + no user memory (exact flags confirmed at
  build).
- Fixed prompt (reused verbatim) keeps structure consistent.

Accepted as the price of "bill each member's own Claude."

---

## Work items

### Desktop (electron)
- **`story-gen.cjs`** (new) — mirrors `titler.cjs`'s throttled refresh: for each
  `STORY_WINDOWS` entry with new activity, on session-end, fetch evidence, spawn
  `claude -p` from the scratch cwd with the pinned model + clean context, capture
  stdout as the narrative. Reuse the prompt verbatim from
  `api/.../story-llm.client.ts` (lines ~64–106).
- **Scratch cwd** under `userData` (e.g. `story-scratch/`) — fixed, disposable.
- **Push** the narrative via the existing sync / device-signature path
  (`sync.cjs`).

### Desktop tracker
- **`dataReader.cjs`** — add an ignore rule for the `story-scratch` project so its
  sessions/tokens/activity never enter the DevSnapshot. (Single rule; mirrors the
  titler-overhead exclusion philosophy.)

### Server (NestJS)
- **`GET` evidence-for-self** — lightweight endpoint returning the assembled
  evidence text for the caller's own member id + window; reuses
  `story.service.ts` `buildEvidence`.
- **`POST /ropeteam/story/push`** (new) — device-signature-authed; member submits
  `{window, narrative, evidenceCounts}`; server validates it's self and saves via
  the existing `ProgressStory` store.
- **Read path** — unchanged (`getCached` + `getMemberSnapshot` gate).
- **Retire raw key** — after one rollout cycle: drop `StoryLlmClient` usage and
  `storyApiKey` from coder.

### UI (desktop `ProgressStory.jsx`, web later)
- Show cached story + **staleness label** (Decision 5). Manager view is
  read-only; no client-triggered generation.

---

## Verify at build (not blockers)
- Headless `claude -p` generates non-interactively for an already-logged-in member
  (no re-auth prompt).
- Exact flags to pin the model and run with clean settings / no user memory.
- `dataReader` ignore rule genuinely excludes the scratch cwd across all its scan
  roots (`~/.claude/projects`, `CLAUDE_CONFIG_DIR`, sandbox containers, Cowork).

## Rollout order
1. Server: evidence-for-self + `story/push` (behind the existing gates).
2. Desktop: `story-gen.cjs` + scratch cwd + tracker ignore rule.
3. Prove on real members; watch that excluded sessions truly don't appear in
   metrics and stories stay fresh.
4. UI staleness label.
5. Remove the shared coder key.
