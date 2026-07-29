#!/usr/bin/env python3
"""
Refuse a hook declared after an early return.

React error #310 — "rendered more hooks than during the previous render".
Settings returns early while it loads (`if (!draft) return ...`), so a hook
below that line ran on some renders and not others. The screen went blank
with a minified error and NOTHING caught it: there is no ESLint here, and
both `vite build` and `node --check` pass happily.

Exits non-zero on a finding. Run from app/:  python3 scripts/check-hook-order.py
"""
import re, pathlib

HOOK = re.compile(r'^  (?:const|let|var)?\s*\[?[\w,\s]*\]?\s*=?\s*use[A-Z]\w*\s*\(|^  use[A-Z]\w*\s*\(')
EARLY = re.compile(r'^  (?:if\s*\(.*\)\s*return\b|return\b)')
# Any TOP-LEVEL declaration ends the previous function body. Segmenting only on
# capitalised names treated custom hooks (`useMyTeams`) and plain helpers
# (`sortDevs`) as part of the component above them.
BOUNDARY = re.compile(r'^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|let|var|class)\s+\w+')

bad = []
for root in ['src']:
    for p in sorted(pathlib.Path(root).rglob('*')):
        if p.suffix not in {'.jsx', '.tsx'} or not p.is_file():
            continue
        lines = p.read_text().split('\n')
        starts = [i for i, l in enumerate(lines) if BOUNDARY.match(l)] or [0]
        starts.append(len(lines))
        for a, b in zip(starts, starts[1:]):
            body = lines[a:b]
            ret = next((i for i, l in enumerate(body) if EARLY.match(l)), None)
            if ret is None:
                continue
            hook = next((i for i in range(ret + 1, len(body)) if HOOK.match(body[i])), None)
            if hook is not None:
                bad.append((str(p), a + hook + 1, body[hook].strip()[:64],
                            a + ret + 1, body[ret].strip()[:52]))

print(f'FOUND {len(bad)}' if bad else 'CLEAN — no hook runs after an early return')
for f, ln, code, rln, rcode in bad:
    print(f'\n  {f}:{ln}\n      hook:  {code}\n      after: line {rln}  {rcode}')

import sys
sys.exit(1 if bad else 0)
