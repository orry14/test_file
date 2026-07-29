'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { scoreWindow, projectAliases } = require('./capture.cjs');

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
