# Code and Git Rules

## Code Comments

- Keep comments concise and natural, as written by a human developer.
- Never add verbose comments or comments that merely describe obvious code.
- Add a comment only when it explains non-obvious reasoning, behavior, or constraints.
- Never mention ticket numbers in source code or code comments.
- Never introduce placeholder or process comments containing:
    - TODO
    - FIXME
    - XXX
    - HACK
    - WIP
    - TBD
    - TEMP
    - DEBUG
    - LOG
- These restrictions apply to comments and temporary markers. They do not prohibit legitimate logging or debugging functionality.
- Do not add AI attribution or references to Claude in source code or comments.

## Commit Messages

- Commit messages must be concise and natural, as written by a human developer.
- Never add `Co-authored-by` trailers.
- Never mention Claude, AI assistance, or generated code.
- Use only the following commit types:
    - `feat`
    - `fix`
    - `chore`
    - `refactor`
    - `test`
    - `docs`
    - `style`
    - `ci`
    - `perf`
    - `build`
    - `merge`
    - `revert`

### With a ticket number

Use:

`type: (TICKET-NUMBER) concise description`

Example:

`feat: (TC-1234) add playlist filtering`

### Without a ticket number

Use:

`type: concise description`

Example:

`fix: prevent duplicate playlist entries`

- Never invent a ticket number.
- Never use `XXX` or another placeholder when no ticket number is available.
- Do not end the subject with a period.
- Do not add a detailed commit body unless I explicitly request one.