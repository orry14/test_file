import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { ContextRail } from '../dist/collab/ContextRail.js';

/**
 * SSR-rendered, so effects do not run: what is asserted here is the surface the
 * rail presents from its PROPS — collapse, overlaps, current-file awareness and
 * initial states. The data-driven states (authorized vs denied, commit diffs,
 * project switching) are exercised where the data actually comes from, in
 * apps/desktop/app/electron/context-client.test.cjs.
 */

/** A source that never settles — the rail should show its initial states. */
const idleSource = {
  projectContext: () => new Promise(() => {}),
  decisions: () => new Promise(() => {}),
  collaborators: () => new Promise(() => {}),
  commits: () => new Promise(() => {}),
  whoKnows: () => new Promise(() => {}),
  showCommit: () => new Promise(() => {}),
};

const render = (props) =>
  renderToStaticMarkup(
    h(ContextRail, {
      projectName: 'ropeteam-api',
      source: idleSource,
      collapsed: false,
      onToggleCollapsed: () => {},
      ...props,
    }),
  );

test('collapsed: shows a spine only, and none of the section content', () => {
  const out = render({ collapsed: true });
  assert.match(out, /Show project context/);
  assert.ok(!out.includes('Committed changes'), 'no sections render while collapsed');
  assert.ok(!out.includes('Collaborators'));
});

test('collapsed: an overlap still shows a dot, so a warning is never hidden by collapsing', () => {
  const quiet = render({ collapsed: true });
  const noisy = render({
    collapsed: true,
    overlaps: [{ peerId: 'b', peerName: 'Bo', sharedFiles: ['src/a.ts'] }],
  });
  assert.ok(noisy.length > quiet.length, 'the collapsed spine gains an indicator');
  assert.match(noisy, /E0A33A/, 'the amber marker is present');
});

test('expanded: renders every section and the project name', () => {
  const out = render({});
  for (const title of ['Project', 'Decisions', 'Collaborators', 'Who knows this file', 'Committed changes']) {
    assert.ok(out.includes(title), `${title} section is present`);
  }
  assert.match(out, /ropeteam-api/);
  assert.match(out, /Hide project context/);
});

test('live overlap names the exact shared file, reusing the host’s data', () => {
  const out = render({
    overlaps: [{ peerId: 'b', peerName: 'Bo', sharedFiles: ['src/auth/oauth.ts', 'src/b.ts'] }],
  });
  assert.match(out, /Bo/);
  assert.match(out, /src\/auth\/oauth\.ts/);
});

test('overlap with more than two shared files summarises the rest', () => {
  const out = render({
    overlaps: [{ peerId: 'b', peerName: 'Bo', sharedFiles: ['a.ts', 'b.ts', 'c.ts', 'd.ts'] }],
  });
  assert.match(out, /\+2/);
});

test('no overlaps renders no warning at all', () => {
  const out = render({ overlaps: [] });
  assert.ok(!out.includes('is also in'), 'silence when there is nothing to say');
});

test('current-file awareness: prompts when unknown, shows the path when known', () => {
  const none = render({ currentPath: null });
  assert.match(none, /Open or edit a file/);

  const known = render({ currentPath: 'src/auth/oauth.ts' });
  assert.match(known, /src\/auth\/oauth\.ts/);
  assert.ok(!known.includes('Open or edit a file'));
});

test('sections default to loading rather than to an empty claim', () => {
  const out = render({});
  // "No decisions recorded" before the read returns would be a lie.
  assert.match(out, /Loading…/);
  assert.ok(!out.includes('No decisions recorded yet'));
});

test('a known file never claims "no edits" before the read has returned', () => {
  // The first render has not run its effect yet. Saying "No recorded edits"
  // there states a fact nobody has checked.
  const out = render({ currentPath: 'src/auth/oauth.ts' });
  assert.ok(!out.includes('No recorded edits'), 'must not answer before asking');
  assert.match(out, /Loading…/);
});

test('the rail renders no transcript or patch surface', () => {
  const out = render({ currentPath: 'src/a.ts', overlaps: [{ peerId: 'b', peerName: 'Bo', sharedFiles: ['src/a.ts'] }] });
  for (const forbidden of ['transcript', 'Transcript', 'patch', 'Patch', 'conversation']) {
    assert.ok(!out.includes(forbidden), `${forbidden} must not appear in the rail`);
  }
});

test('the collapsed toggle is a real button with an accessible name', () => {
  assert.match(render({ collapsed: true }), /aria-label="Show project context"/);
  assert.match(render({}), /aria-label="Hide project context"/);
});

/**
 * Phase B — uncommitted change SHAPE beside the overlap it belongs to.
 *
 * The pointed cases are the honest ones: a file with no measurement must render
 * exactly as it did before, and a peer's numbers must never land on the wrong
 * file.
 */
test('an overlapping file shows the peer’s uncommitted counts when known', () => {
  const html = render({
    overlaps: [
      {
        peerId: 'p1',
        peerName: 'Sofia Reyes',
        sharedFiles: ['src/auth/oauth.ts'],
        sharedFileShapes: [{ path: 'src/auth/oauth.ts', added: 180, removed: 40 }],
      },
    ],
  });
  assert.match(html, /Sofia Reyes/);
  assert.match(html, /src\/auth\/oauth\.ts/);
  assert.match(html, /\+180/);
  assert.match(html, /−40/);
  assert.match(html, /uncommitted/);
});

test('a file with no measurement renders exactly as before — no invented zero', () => {
  const html = render({
    overlaps: [{ peerId: 'p1', peerName: 'Sofia', sharedFiles: ['src/auth/oauth.ts'] }],
  });
  assert.match(html, /src\/auth\/oauth\.ts/);
  assert.ok(!/\+0/.test(html), 'absent shape must not become +0');
  assert.ok(!/uncommitted/.test(html), 'and must not claim anything about uncommitted work');
});

test('counts land on their own file, never a neighbour', () => {
  const html = render({
    overlaps: [
      {
        peerId: 'p1',
        peerName: 'Sofia',
        sharedFiles: ['a.ts', 'b.ts'],
        sharedFileShapes: [{ path: 'b.ts', added: 77, removed: 3 }],
      },
    ],
  });
  // Only b.ts is measured; the markup must attach 77 after b.ts, not a.ts.
  const iA = html.indexOf('a.ts');
  const iB = html.indexOf('b.ts');
  const i77 = html.indexOf('+77');
  assert.ok(iA >= 0 && iB > iA && i77 > iB, 'the count must follow the file it belongs to');
});

test('untracked names and diff content can never reach the rail', () => {
  const html = render({
    overlaps: [
      {
        peerId: 'p1',
        peerName: 'Sofia',
        sharedFiles: ['a.ts'],
        sharedFileShapes: [
          { path: 'a.ts', added: 1, removed: 1, patch: '@@ -1 +1 @@', untrackedNames: ['.env'] },
        ],
      },
    ],
  });
  for (const leak of ['@@ -', '.env', 'untrackedNames', 'patch']) {
    assert.ok(!html.includes(leak), `the rail must never render ${leak}`);
  }
});

/**
 * C0 — the handoff. Ropeteam names the person and stops.
 *
 * The tests that matter are the negative ones: this must not become a messaging
 * feature by accident, and it must not leak a contact detail Ropeteam was never
 * asked to publish.
 */
test('an overlap ends with a handoff to the team’s own channel', () => {
  const html = render({
    overlaps: [{ peerId: 'p1', peerName: 'Sofia Reyes', sharedFiles: ['src/auth/oauth.ts'] }],
  });
  assert.match(html, /Ask Sofia in your usual channel/);
});

test('the handoff carries no contact detail and no way to send anything', () => {
  const html = render({
    overlaps: [{ peerId: 'p1', peerName: 'Sofia Reyes', sharedFiles: ['a.ts'] }],
  });
  // No address, no link, no input, no button — a sentence, not a channel.
  assert.ok(!/@/.test(html.replace(/&#x27;|&quot;/g, '')), 'no email address may appear');
  assert.ok(!/mailto:|href=|<input|<textarea|<form/.test(html), 'nothing sendable may appear');
  assert.ok(!/slack\.com|teams\.microsoft/.test(html), 'no third-party deep link');
});

test('a peer with a single-word name still gets a sensible handoff', () => {
  const html = render({ overlaps: [{ peerId: 'p1', peerName: 'Sofia', sharedFiles: ['a.ts'] }] });
  assert.match(html, /Ask Sofia in your usual channel/);
});

test('no overlap means no handoff — it never appears on its own', () => {
  const html = render({ overlaps: [] });
  assert.ok(!/usual channel/.test(html));
});
