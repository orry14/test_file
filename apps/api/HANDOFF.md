# Handoff — 6 Aug 2026

Read `CLAUDE.md` first; it is the standing brief. This file is only what a
session picking up *from here* needs that CLAUDE.md does not already say.

## State

| repo | tip | state |
|---|---|---|
| `ropeteam-api` | `ce5640e` | pushed · deployed (`99c2ed9` is the running build; `ce5640e` is docs-only) |
| `ropeteam-app` | `df90a2a` (v1.8.3) | pushed · `pnpm verify` passes |
| `ropeteam-ui` | `3c74b40` | pushed · `pnpm build` clean |

`https://api.ropeteam.ai/health` → 200. Nothing uncommitted anywhere.

**The desktop has NOT been packaged with this work yet.** Several reported
"bugs" were the running app predating the fix — check the build before chasing
anything on the desktop.

## Verify before you push

Desktop has one gate now — use it, and read its exit code:

```bash
cd ropeteam-app/app && pnpm verify
```

build → hook order → `no-undef` + `react/jsx-no-undef` → workbench, chat-agent,
git-stat, presence suites. It exists because a commit was pushed past a failing
check in this session.

API: `pnpm check:all && pnpm test` (693). Web: `pnpm build` (tsc runs in it).

## Open work, most valuable first

### 1. Report window-bucket mismatch — server

Fully written up at the top of `PENDING.md`. Short version: `getReport` looks up
an EXACT week bucket computed by the *viewer's* machine, so two managers in
different timezones get different answers for the same person. The ±26h range
match already exists in `listReportsForWindow` (written for the digest) — copy
that rule rather than write a second one.

Symptom: report blank past ~90s for someone who clearly worked. Under 90s it is
just generating; the clients now retry with backoff and say so.

### 2. Workbench — send / stop button visibility

`wb-sendbtn` (ArrowUp) and `wb-stopbtn` both exist in `Workbench.jsx`; stop only
renders while `busy`. Reported as "no send icon" and "no way to stop", so they
are not being found. Not investigated — likely CSS/placement, possibly the
same corner the Edo launcher occupies (see below).

### 3. Chat scroll — re-check before chasing

"Can't scroll down in the chat" was reported before the `min-height: 0` fix
(`1ad2139`). A flex child that scrolls needs `min-height: 0`; this codebase has
now had that bug three times (Workbench composer, horizontal scrollbar, chat).
Confirm against a fresh build first.

### 4. Notification surfaces on web

Desktop has chime, dock badge, rail badge and a native notification, all owned
by the app shell. Web has none — the browser equivalents (tab title, the
`Notification` permission prompt, autoplay rules) are different mechanisms, so
this is a design question, not a port.

## Things this session learned the hard way

- **`.edobot-fab` is `position: fixed; right: 22px; bottom: 22px`, 60px.** It
  sits on any bottom-right control. The chat composer reserves 92px for it;
  anything else placed there will be unclickable and will look like a dead
  button rather than an overlay.
- **In-memory repo tests cannot see storage constraints.** Reaction ids were
  joined on `U+0000`; every write 500'd with `invalid byte sequence for
  encoding "UTF8": 0x00` while the specs passed, because `ChatRepository` is a
  `Map`. Separator is `U+001F` now, pinned by a test. Anything that becomes part
  of a Postgres key needs a real-storage thought, not just a collision one.
- **`no-undef` does not see JSX tags.** Proven with a probe: an undefined
  variable is reported, `<UndefinedComponent/>` beside it is not. That is why
  `react/jsx-no-undef` was added. `vite build` passes on both.
- **The socket is one connection for the whole app, on both clients.** Owned by
  a screen, presence means "is looking at that screen". `subscribeChat()` from
  the shell holds it; screens subscribe and must never close it. Late
  subscribers get `lastPresence` replayed, because presence is pushed on
  connect and then only on join/leave. Pinned by `test:presence`.
- **A miss is not always "there is nothing".** `getReport` starts a generation
  and returns null, expecting the caller to poll. Two clients rendered that as
  empty and never asked again. Both now back off (2s…90s) and say "Writing this
  report" rather than implying the member did no work.
- **Resume works.** Tested end to end: same session id, recalled a word from the
  first run. The *"This session is being continued from a previous
  conversation…"* banner is Claude Code's own context compaction, not a fresh
  agent. Do not chase it.

## Chat feature map (new this session)

Server: `chat.service.ts` — reactions (`react`), threads (`readReplies`,
`replyCount`), edit/delete (`editMessage`, `deleteMessage`),
`purgeChatForUser`. Doc types `chat_message`, `chat_reaction`.

Rules that are structural, not preference:

- **Delete is a tombstone.** The thread cursor is `(createdAt, id)`; removing a
  row mid-page makes a poller skip whatever shared its millisecond. Text is
  cleared, the row stays, reactions on it are dropped.
- **`mine` on a reaction is per reader and is never broadcast** — it would be a
  lie for everyone else on the thread.
- **Reactor ids go out per message, never aggregated per person.** Naming who
  reacted to a message is information about the message; counting how often a
  person is reacted to is a ranking of people. A test asserts the service
  contains no `reactionsReceived` / `topReactors` / `mostReacted` /
  `reactionScore`.
- **`deleteAllForUser` covers messages AND reactions in one call.** There was no
  chat delete at all before this; it is deliberately NOT wired into
  `removeUser`, which is a reversible deactivation today. Making that
  irreversible is a retention decision, not a refactor.

## Diagnostics worth knowing

```bash
pnpm gen:sources -- --slug napster   # device vs server generation, per org
pnpm digest:probe -- --org napster   # which ceiling a digest hit
pnpm report:probe -- --org X --email Y --generate --save
```

`gen:sources` measured 79% of reports generated free on member machines, 21% on
our key, and **13 of 36 members whose local generation has never once worked**
despite an enrolled, active app. That is what "Connect Claude" in the desktop
header exists to surface.
