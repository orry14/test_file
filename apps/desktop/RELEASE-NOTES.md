# Ropeteam desktop — release notes

## 1.8.0

The two big additions are **Workbench** and **Chat**. Everything below runs on
your own machine and your own Claude subscription; what syncs follows your
org's transcript settings — secrets stripped first, private sessions never.

### Workbench — Claude Code, inside Ropeteam

Run Claude in any of your real projects without leaving the app.

- **Your sessions are there.** The sidebar lists your Claude Code sessions
  grouped by project, with search. Open one and its history loads — you are
  continuing the same session, not starting a copy.
- **It answers permission prompts now.** Previously anything needing approval
  was refused with nothing on screen to approve it, so "manual" mode could not
  work at all. A run that wants to edit a file or touch a path outside the
  project now asks, showing the tool and the path: **Allow once**, **Always
  allow**, or **Don't allow**.
- **Attach files and folders.** They appear as chips above the box instead of a
  long path pasted into what you were typing. Anything you attach from outside
  the project is granted to that run, so it can actually be read — before, the
  mention pointed at a path the run had no permission to open.
- **Permission modes, effort levels and a model picker**, matching the CLI.
- Markdown rendering, live tool results, sub-agent runs shown as their own
  thread, and slash commands rendered as commands rather than as your words.

### Chat

- Channels and DMs, with avatars so you can see who is talking.
- **@mentions** with a picker, highlighted in the message.
- **Typing indicators and presence**, live over a websocket — messages arrive
  instantly rather than on a timer.
- Agents appear as agents, with a chip, never as a teammate.

### Connect Claude

A new button in the header, and it only appears when something is wrong.

Your work summaries and progress stories are written on your own machine
through your own Claude subscription. If Claude Code cannot sign in there, we
generate them on our servers instead — so nothing ever broke, and nothing ever
said anything either. On the team we measured, a third of people had been in
that state without knowing.

If the button appears, one click signs you in. Nothing to type, and no terminal.
When everything is healthy you will never see it.

### Fixes

- Sessions started in a git worktree that has since been deleted now open and
  resume against the repo they belonged to, instead of reporting the project as
  missing.
- Session history loads for sessions whose transcript is stored under a
  different directory than the one they report.
- Sessions that Claude Code never got round to naming are named on your machine,
  so the list reads like `/resume` instead of showing the first line of your
  prompt.
- The rail folds overflow into a menu rather than scrolling; Chat and Workbench
  fill the content column properly.
