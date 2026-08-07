'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const {
  scoreWindow, projectAliases, candidateWindows, portsFromBuild, processAliases,
  rankVisionCandidates, learnedAliases, rememberAliases, init,
} = require('./capture.cjs');

// Measured on a real team: 1 build screenshot across 229 sessions. The gate
// compared a window title against the REPO FOLDER name, so a browser tab
// reading "Ropeteam" never matched project "ropeteam-ui".
test('the repo name alone does not have to appear in the title', () => {
  const aliases = projectAliases('ropeteam-ui', null);
  assert.ok(scoreWindow('Ropeteam — Overview', aliases) > 0, 'product name should match');
  assert.ok(scoreWindow('Ropeteam', aliases) > 0);
});

test('generic path tokens never become an identity', () => {
  const aliases = projectAliases('some-api', null);
  assert.equal(scoreWindow('API Reference — Postman', aliases), 0);
  assert.equal(scoreWindow('app — Finder', aliases), 0);
});

test('an unrelated window still scores zero', () => {
  const aliases = projectAliases('ropeteam-ui', null);
  assert.equal(scoreWindow('Untitled Spreadsheet', aliases), 0);
  assert.equal(scoreWindow('', aliases), 0);
});

test('private surfaces are refused even if the name matches', () => {
  const aliases = projectAliases('ropeteam-ui', null);
  assert.equal(scoreWindow('Slack | ropeteam | general', aliases), 0);
  assert.equal(scoreWindow('1Password — ropeteam', aliases), 0);
  assert.equal(scoreWindow('Mail — ropeteam release', aliases), 0);
});

test('reads the name a user actually sees from the project itself', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'internal-pkg-name',
    productName: 'Aaliyah',
    scripts: { dev: 'vite --port 5199' },
  }));
  fs.writeFileSync(path.join(dir, 'index.html'), '<html><head><title>Aaliyah Studio</title></head></html>');
  const aliases = projectAliases('aaliyah-electron-app', dir);

  assert.ok(scoreWindow('Aaliyah', aliases) > 0, 'productName');
  assert.ok(scoreWindow('Aaliyah Studio — Chrome', aliases) > 0, 'index.html title');
  assert.ok(scoreWindow('localhost:5199/settings', aliases) > 0, 'dev-server port');
  assert.equal(scoreWindow('localhost:3000/other', aliases), 0, 'a different port is not this project');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a dev-server hit still needs an identity match', () => {
  const aliases = projectAliases('ropeteam-ui', null);
  assert.equal(scoreWindow('localhost:5173 — unrelated', aliases), 0);
  assert.ok(scoreWindow('Ropeteam · localhost:5173', aliases) > scoreWindow('Ropeteam', aliases),
    'localhost should boost a real match, not create one');
});

test('deny-listed and own windows never become fallback candidates', () => {
  const sources = [
    { name: 'Slack | ropeteam | general' },
    { name: 'Ropeteam — Activity' },
    { name: '' },
    { name: 'Electron' },
  ];
  assert.deepEqual(candidateWindows(sources, 'Ropeteam').map((s) => s.name), ['Electron']);
});

// Framework-default ports are never probed: another project's dev server on
// 5173 would answer with its own title and its own window would match it.
test('only ports the project declared are probed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'aurora', scripts: { dev: 'vite --port 5199' },
  }));
  assert.deepEqual(portsFromBuild('npm run dev', dir), [5199]);
  assert.deepEqual(portsFromBuild('vite build', null), [], 'a bare vite build declares nothing');
  assert.deepEqual(portsFromBuild('PORT=4100 node server.js', null), [4100]);
  fs.rmSync(dir, { recursive: true, force: true });
});

// A dev build titled "Electron" or a native app fresh out of the compiler
// carries no project name in its title — but the process that put the window
// on screen was launched from the project directory and knows the name.
test('project-launched processes name the app its window does not', () => {
  const root = '/Users/dev/works/aurora';
  const ps = [
    '/Users/dev/works/aurora/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron /Users/dev/works/aurora',
    '/Users/dev/works/aurora/build/Debug/Aurora.app/Contents/MacOS/Aurora',
    '/Users/dev/works/aurora/target/debug/rustytool --serve',
    'node /Users/dev/works/aurora/server.js',
    '/Applications/Slack.app/Contents/MacOS/Slack',
  ].join('\n');
  const { specific, generic } = processAliases(ps, root);
  assert.ok(generic.has('electron'), 'electron is a generic identity, not a specific one');
  assert.ok(!specific.has('electron'));
  assert.ok(specific.has('aurora'), '.app bundle built inside the project');
  assert.ok(specific.has('rustytool'), 'project-local binary');
  assert.ok(!specific.has('slack'), 'apps not launched from the project stay out');
  assert.ok(!specific.has('server.js') && !specific.has('node'), 'scripts and runners are not app names');
});

// Each of these once minted a fake identity: node_modules/.bin/vite made every
// "Vite" docs tab capturable, an editor opened WITH a project file became the
// project, and any path argument under the root donated its basename.
test('tools, editors and path arguments never become the project identity', () => {
  const root = '/Users/dev/works/aurora';
  const cases = [
    'node /Users/dev/works/aurora/node_modules/.bin/vite',
    'node /Users/dev/works/aurora/node_modules/.bin/next dev',
    '/Applications/Emacs.app/Contents/MacOS/Emacs /Users/dev/works/aurora/main.rs',
    '/Applications/Sublime Text.app/Contents/MacOS/sublime_text /Users/dev/works/aurora',
    'tail -f /Users/dev/works/aurora/logs',
  ];
  for (const line of cases) {
    const { specific } = processAliases(line, root);
    assert.deepEqual([...specific], [], `mined identity from: ${line}`);
  }
});

test('a project root containing a space mines nothing', () => {
  const root = '/Users/dev/side projects/aurora';
  const { specific } = processAliases(`/Users/dev/side projects/aurora/target/debug/mytool`, root);
  assert.deepEqual([...specific], [], 'a truncated path token is not an identity');
});

test('vision candidates a process vouches for go to the model first', () => {
  const c = [{ name: 'Quarterly Report — Pages' }, { name: 'localhost:5173' }, { name: 'Electron' }];
  const ranked = rankVisionCandidates(c, new Set(['electron']));
  assert.equal(ranked[0].name, 'Electron');
  assert.equal(ranked[1].name, 'localhost:5173');
});

// The vision model's app_name is free text — "Google Chrome" learned as an
// identity would claim every Chrome window for this project forever.
test('generic titles and host-app names are refused, real ones round-trip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  init(dir);
  rememberAliases('/repo/aurora', ['Electron', 'app', '', 'Google Chrome', 'Terminal', 'Aurora Studio', 'Slack | aurora']);
  assert.deepEqual(learnedAliases('/repo/aurora'), ['aurora studio']);
  assert.deepEqual(learnedAliases('/repo/other'), [], 'learned titles are per project');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a corrupt alias file reads as empty, not as a crash', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  init(dir);
  fs.writeFileSync(path.join(dir, 'screenshots', 'window-aliases.json'), 'null');
  assert.deepEqual(learnedAliases('/repo/aurora'), []);
  fs.writeFileSync(path.join(dir, 'screenshots', 'window-aliases.json'), '{"/repo/aurora": "not-a-list"}');
  assert.deepEqual(learnedAliases('/repo/aurora'), []);
  rememberAliases('/repo/aurora', ['Aurora Studio']);
  assert.deepEqual(learnedAliases('/repo/aurora'), ['aurora studio'], 'writing self-heals the file');
  fs.rmSync(dir, { recursive: true, force: true });
});
