# ropeteam monorepo

Three apps, one repo: `apps/desktop/app` (Electron, package `ropeteam`),
`apps/web/app` (package `ropeteam-ui`), `apps/api/app` (NestJS, package
`ropeteam-api`). Shared packages land under `packages/`. Each app keeps its own
CLAUDE.md with app-specific context — read it when working in that app.

Until shared packages exist: any user-facing change to one client lands on the
other client in the same sitting — the two must not drift.

## RULES

1. Never add verbose comments , it should always be like human dev
2. Never add verbose commit messages , it should always be like human dev, no multi line comments
3. Never add coauthored by in commit messages or comments , it should always be like human dev
3. Do not ever mention ticket number in code or comments
4. Do not ever write TODOs in code
5. Do not ever write FIXMEs in code
6. Do not ever write XXXs in code
7. Do not ever write HACKs in code
8. Do not ever write WIPs in code
9. Do not ever write TBDs in code
10. Do not ever write TEMP in code
11. Do not ever write DEBUG in code
12. Do not ever write LOG in code
13. Commit message should be in this format feat: (ticket number) description, fix: (ticket number) description, chore: (ticket number) description, refactor: (ticket number) description, test: (ticket number) description, docs: (ticket number) description, style: (ticket number) description, ci: (ticket number) description, perf: (ticket number) description, build: (ticket number) description, merge: (ticket number) description, revert: (ticket number) description**
