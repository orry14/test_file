import { describe, expect, it } from '@jest/globals';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * THE SERVER HAS NO WAY TO RUN ANYONE'S CLAUDE — pinned structurally.
 *
 * The product promise is that Ropeteam supplies context and nothing else:
 * inference happens on the collaborator's own machine, under their own
 * subscription. That promise is only as good as the absence of a server-side
 * execution path, so this file asserts the absence rather than trusting it.
 *
 * ── WHAT THIS PROVES, AND WHAT IT DOES NOT ─────────────────────────────────
 * Proved: no HTTP route in the ropeteam module accepts a prompt for execution,
 * no service in the collaborator-facing read path shells out, and the API never
 * reads an Anthropic credential on behalf of a collaborator.
 *
 * Not proved, and not provable here: that two people used two different
 * Anthropic accounts. That is a fact about two machines, not about this
 * repository. Wherever it matters, the honest answer is UNTESTED.
 *
 * Note the deliberate exception below: the server DOES hold a model key for its
 * own fallback doc generation (`refreshDocInBackground`). That is Ropeteam
 * generating Ropeteam's own documents with Ropeteam's own key — never a
 * collaborator's request being executed on someone else's behalf, and never a
 * path a collaborator can reach. The tests pin that distinction.
 */

const HERE = join(process.cwd(), 'src', 'modules', 'ropeteam');

const filesIn = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return filesIn(full);
    return full.endsWith('.ts') && !full.endsWith('.spec.ts') ? [full] : [];
  });

describe('own-machine / own-subscription — the server cannot execute for you', () => {
  it('exposes no route that would run a prompt or a command', () => {
    const controller = readFileSync(join(HERE, 'ropeteam.controller.ts'), 'utf8');
    // Every routed path in the module, as written in the decorators.
    const routes = [...controller.matchAll(/@(?:Get|Post|Put|Patch|Delete)\('([^']*)'\)/g)].map(
      (m) => m[1],
    );
    expect(routes.length).toBeGreaterThan(20); // the scan found the routes at all

    const EXECUTION_SHAPED = /(^|[/-])(execute|exec|run|eval|shell|command|cmd|completion|complete|prompt|infer|inference|generate-text|proxy)([/-]|$)/i;
    const offenders = routes.filter((r) => EXECUTION_SHAPED.test(r));
    expect(offenders).toEqual([]);
  });

  it('never reads an Anthropic credential in the collaborator-facing read path', () => {
    // These are the services a collaborator's MCP call actually reaches.
    const COLLABORATOR_PATH = [
      'doc.service.ts',
      'project-access.service.ts',
      'project-file-context.service.ts',
      'path-knowledge.service.ts',
      'path-knowledge.ts',
      'live-overlap.service.ts',
      'work-overlap.ts',
      'project-registry.ts',
      'project-standing.ts',
    ];
    for (const f of COLLABORATOR_PATH) {
      const src = readFileSync(join(HERE, f), 'utf8');
      expect(src).not.toMatch(/ANTHROPIC_API_KEY|anthropicKey|sk-ant-/);
    }
  });

  it('no service in the ropeteam module shells out to a subprocess', () => {
    // The desktop's git-stat.cjs is the only place in the product permitted to
    // run a subprocess, and it runs on the member's OWN machine against their
    // OWN checkout. The server has no equivalent and must never grow one: it
    // holds no repository, so anything it executed would be executing for
    // someone else.
    for (const file of filesIn(HERE)) {
      const src = readFileSync(file, 'utf8');
      expect({ file, matched: /child_process|execFile\(|spawn\(|execSync\(/.test(src) }).toEqual({
        file,
        matched: false,
      });
    }
  });

  it('the only model call is Ropeteam generating its own docs, never a collaborator request', () => {
    const doc = readFileSync(join(HERE, 'doc.service.ts'), 'utf8');
    // `generateJson` is the single server-side model call in this module.
    const callSites = [...doc.matchAll(/this\.llm\.generateJson\(/g)];
    expect(callSites).toHaveLength(1);
    // And it lives inside the background refresh, which takes no caller input:
    // the actor is the literal 'system'.
    expect(doc).toMatch(/refreshDocInBackground[\s\S]*?prepareDoc\('system'/);
  });
});
