# Three-person collaboration test — what ran, what cannot run here

**Executed:** 20 Aug 2026, against the live dogfood stack (API :3000 on Postgres :5433).
**Identities:** A = `aashish@scaleus.ai` (owner) · B = `collab-dogfood@scaleus.ai` · C = `collab-c@scaleus.ai` (created today, joined last).

Each identity is a real org member with its **own enrolled device holding its own Ed25519
keypair** in its own data directory; every call below rode a genuinely signed envelope. What the
three identities share is **one laptop and one Claude login** — the honest boundary of this
environment, detailed at the end.

## The matrix, as executed

| # | Claim | Result | Evidence |
|---|---|---|---|
| 1 | A has existing project context | **PASS** | `ropeteam` PRD rev 2 + 2 decisions; `ropeteam-monorepo` PRD rev 1 + 1 decision |
| 2 | B receives it via their own Claude Code, nothing pasted | **PASS** (prior round, real CLI) | run logs `run1/2.jsonl` |
| 3 | C joins later and receives the same context | **PASS** | C denied pre-grant → discovers → requests → A approves **from A's own device** → C reads PRD rev 2 + 2 decisions |
| 4 | B and C use their own Claude Code independently | **PASS** (same login — see boundary) | C's real CLI run: 6 tool calls, correct project, graded answer |
| 5 | A, B, C work simultaneously on different files | **PASS** | three members' sessions coexist on two projects |
| 6 | B and C touch the same file → overlap reported both ways | **PASS** | B sees `New Employee C … doc.service.ts (+12 −1)`; C sees `Dogfood Collaborator … (+61 −4)`; both `relation: other-member` |
| 7 | System identifies who worked on the file/feature | **PASS** | `who_knows_path`: both named; `work_attribution`: CONFIRMED B, INFERRED C, with stated basis |
| 8 | Relevant diff/change information is shown | **PASS** | change feed names B's commit `fa1b04c9`; C opened the **actual patch from C's own clone** via MCP |
| 9 | A revokes B | **PASS** | `project-access/revoke` → `revoked` |
| 10 | B loses context access immediately | **PASS** | docs, changes, attribution, who-knows, overlaps: all 403 on the next call — while B was on the roster AND on a shared team with A |
| 11 | C remains unaffected | **PASS** | C read docs + change feed at the same moment |
| 12 | B's unrelated project untouched | **PASS** | B still read `ropeteam` (rev 2) while revoked on `ropeteam-monorepo` |
| 13 | No access to another project without authorization | **PASS** for the granted path | C pre-grant: `ropeteam` denied + undiscoverable projects answer "Unknown project" — **but see the roster finding below** |
| 14 | No access to private conversations or credentials | **PASS** | transcript rows: 0; C's private session ("salary negotiation") invisible to who-knows/attribution/changes; no credential in any payload (harness + greps) |

## Finding made by this test — roster self-admission (pre-existing)

Step 13 is PASS only for members who have never synced sessions naming the project. The test
demonstrated that **syncing a session that merely names a project puts the member on its derived
roster, and a roster entry with no grant row reads as native membership** (`assertReadable` axis 2).
C briefly held full read access to `ropeteam-monorepo` this way before any grant existed. Within an
org this matches the documented trust model ("touch" from working in the org's own repos), but it
means **undiscoverable-project isolation does not hold against an org member willing to fabricate
session metadata**. Pre-existing design, not introduced by this work; recorded as a risk with a
recommendation (bind roster admission to verified evidence — e.g. a commit whose sha the project's
recorded remote contains — rather than to a self-reported project name).

## What this environment cannot prove — and how to prove it

**UNTESTED: subscription and machine independence.** A, B and C shared one macOS user and one
Claude login. The architecture makes credential-sharing structurally absent (no execute route; the
app strips `ANTHROPIC_API_KEY`/`CLAUDE_CODE_OAUTH_TOKEN` from child environments; MCP tools return
text only — all pinned by tests), but *"three people billed three subscriptions"* is a fact about
three machines.

Reproducible plan for real hardware (≈30 min, 3 laptops):

1. **Machine A** (owner): install Ropeteam, sign in as A, work in the repo, let it sync; mark the
   project discoverable.
2. **Machine B**: install Ropeteam, sign in as B under B's own Anthropic account (`claude login`).
   Enrollment auto-registers the MCP bridge. Open Claude Code in a clone; ask the orientation
   question; verify tools fire and context arrives. Check `claude /status` shows B's account;
   check A's Anthropic console shows **no** usage at that time.
3. **Machine C**: same as B, but join via **Request access** and have A approve from Machine A.
4. Overlap: B and C edit the same file, wait one sync tick, both ask "who else is in this file?".
5. Revoke B from Machine A's web UI; on Machine B the next tool call must deny; Machine C must be
   unaffected.
6. Billing separation: compare the three Anthropic consoles' usage timestamps against the session
   times — each machine's activity must appear only under its own account.

Every step above has a scripted equivalent in `scratchpad/dog/` (`setup-c.cjs`, `asrun.cjs`,
`matrix.cjs`, `revoke-matrix.cjs`) for the parts that do not require separate hardware.
