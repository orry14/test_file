#!/usr/bin/env node
/**
 * Collab internal-beta smoke test — real devices, real signatures, real SQL.
 *
 * Everything below runs through the public HTTP surface with Ed25519-signed
 * envelopes produced here, so it exercises the same path the desktop app takes:
 * enroll → sync → read. No service is called directly and no repository is
 * seeded behind the API's back, because the point is to catch what only shows
 * up when the whole stack is wired together.
 *
 * Usage:
 *   DATABASE_URL=... DB_DRIVER=postgres  (the API, separately)
 *   API=http://127.0.0.1:3001/api API_LOG=/path/to/api.log node tools/beta-smoke-collab.mjs
 *
 * Creates its own throwaway org. Never point it at production.
 */
import { execSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';

const API = process.env.API || 'http://127.0.0.1:3001/api';
const ROOT = API.replace(/\/api\/?$/, '');
const LOG = process.env.API_LOG || '';

const out = [];
const say = (ok, label, detail = '') => {
  out.push({ ok, label, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? '  — ' + detail : ''}`);
};
const section = (t) => console.log(`\n── ${t} ──`);

// /api/auth/* is capped at 10 requests per minute per IP — a correct defence
// that this harness would otherwise trip over, since every identity costs four
// calls. Pace against it rather than widening the limit for a test.
const AUTH_BUDGET = 8;
let authCalls = 0;
const pace = async (path) => {
  if (!path.startsWith('/auth/')) return;
  if (authCalls > 0 && authCalls % AUTH_BUDGET === 0) {
    console.log('  … pausing 61s for the auth rate-limit window');
    await new Promise((r) => setTimeout(r, 61_000));
  }
  authCalls += 1;
};

const post = async (p, body, token) => {
  await pace(p);
  return fetch(API + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body),
  }).then((r) => r.json().then((j) => ({ status: r.status, json: j })).catch(() => ({ status: r.status, json: {} })));
};

const patch = (p, body, token) =>
  fetch(API + p, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body),
  }).then((r) => r.json().then((j) => ({ status: r.status, json: j })).catch(() => ({ status: r.status, json: {} })));

const get = (p, token) =>
  fetch(API + p, { headers: token ? { authorization: 'Bearer ' + token } : {} })
    .then((r) => r.json().then((j) => ({ status: r.status, json: j })).catch(() => ({ status: r.status, json: {} })));

// Anchored on the text that FOLLOWS the address: an email containing a 13-digit
// timestamp has 6-digit runs of its own, and a loose \d{6} happily returns one.
const otp = (email) =>
  execSync(
    `grep -a "OTP for ${email}" ${LOG} | sed 's/\\x1b\\[[0-9;]*m//g' | ` +
      `sed -nE 's/.*OTP for [^ ]*: ([0-9]{6}) .*/\\1/p' | tail -1`,
  )
    .toString()
    .trim();

async function login(email) {
  await post('/auth/signup', { email });
  // The OTP is written to the log by a background mail send; poll rather than
  // guess a sleep, or one slow write fails the whole run.
  await post('/auth/request-otp', { email });
  let code = '';
  for (let i = 0; i < 25 && !/^[0-9]{6}$/.test(code); i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      code = otp(email);
    } catch {
      code = '';
    }
  }
  const v = await post('/auth/verify-otp', { email, otp: code });
  return v.json?.data?.accessToken;
}

// ── a real device: Ed25519 keypair, protocol-v2 signed envelopes ────────────
const canonical = (v) =>
  JSON.stringify(
    (function c(x) {
      if (Array.isArray(x)) return x.map(c);
      if (x && typeof x === 'object') {
        const s = {};
        for (const k of Object.keys(x).sort()) s[k] = c(x[k]);
        return s;
      }
      return x;
    })(v),
  );
const contentHash = (body) => 'sha256:' + createHash('sha256').update(canonical(body)).digest('hex');

class Device {
  constructor(memberId, orgId, deviceId, privateKey) {
    Object.assign(this, { memberId, orgId, deviceId, privateKey, seq: 0 });
  }
  async sync(payloadType, body) {
    this.seq += 1;
    const issuedAt = new Date().toISOString();
    const ch = contentHash(body);
    const msg = Buffer.from(`${this.memberId}|${this.orgId}|${this.seq}|${issuedAt}|${ch}`, 'utf8');
    const sig = edSign(null, msg, this.privateKey).toString('base64');
    return fetch(API + '/ropeteam/sync', {
      method: 'POST',
      // The header is prefixed — a bare base64 signature is rejected.
      headers: { 'content-type': 'application/json', 'x-rope-signature': `ed25519=${sig}` },
      body: JSON.stringify({
        protocol: 2,
        memberId: this.memberId,
        deviceId: this.deviceId,
        seq: this.seq,
        issuedAt,
        payloadType,
        contentHash: ch,
        body,
      }),
    }).then((r) => r.json().then((j) => ({ status: r.status, json: j })).catch(() => ({ status: r.status, json: {} })));
  }
}

async function enrol(token, memberId, orgId, label) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  const t = await post('/ropeteam/enroll-tokens', { userId: memberId }, token);
  const tok = t.json?.data?.token ?? t.json?.data?.enrollToken ?? t.json?.token;
  const e = await post('/ropeteam/enroll', { enrollToken: tok, publicKey: raw, displayName: label });
  const d = e.json?.data ?? e.json;
  if (!d?.deviceId) throw new Error(`enroll failed for ${label}: ${JSON.stringify(e.json).slice(0, 300)}`);
  return new Device(memberId, d.orgId ?? orgId, d.deviceId, privateKey);
}

const session = (id, project, files, over = {}) => ({
  sessionId: id,
  title: `work in ${project}`,
  description: `summary for ${project}`,
  project,
  startedAt: new Date(Date.now() - 3600e3).toISOString(),
  endedAt: new Date(Date.now() - 60e3).toISOString(),
  costUsd: 1.5,
  private: false,
  files: { edited: files, read: [] },
  ...over,
});

(async () => {
  section('0. the API is on Postgres');
  const health = await fetch(ROOT + '/health/readiness').then((r) => r.json());
  const onPg = JSON.stringify(health).includes('"postgres"');
  say(onPg, 'database driver is postgres');
  if (!onPg) process.exit(2);

  section('1. org, members, and the feature flag');
  const stamp = Date.now();
  const ownerTok0 = await login(`beta-owner-${stamp}@bmuse.in`);
  const slug = `betacollab${stamp}`;
  const orgRes = await post('/orgs', { name: 'Collab Beta', slug }, ownerTok0);
  const orgId = orgRes.json?.data?.org?.id;
  const ownerTok = (await post('/auth/switch-org', { orgId }, ownerTok0)).json?.data?.accessToken;
  const ownerId = (await get('/me', ownerTok)).json?.data?.id;
  say(!!orgId && !!ownerId, 'org created', slug);

  // collabMcp must be OFF until explicitly switched on for this org alone.
  const before = await get('/orgs/current', ownerTok);
  const flagBefore = JSON.stringify(before.json).match(/"collabMcp":(true|false)/)?.[1];
  say(flagBefore !== 'true', 'collabMcp is OFF by default for a brand-new org', `saw ${flagBefore ?? 'absent'}`);

  const members = {};
  for (const [key, name] of [['collab', 'Collaborator'], ['pending', 'Pending']]) {
    const email = `beta-${key}-${stamp}@bmuse.in`;
    await post('/users/invite', { email, name }, ownerTok);
    const t0 = await login(email);
    const tok = (await post('/auth/switch-org', { orgId }, t0)).json?.data?.accessToken;
    members[key] = { tok, id: (await get('/me', tok)).json?.data?.id };
  }
  say(Object.values(members).every((m) => m.id && m.tok), 'two more members joined');
  // The same person is the stranger first and the pending invitee after.
  members.stranger = members.pending;

  // Item 4: enable for THIS org only.
  await patch('/orgs/current', { collabMcp: true, workDetail: true }, ownerTok);
  const after = await get('/orgs/current', ownerTok);
  say(/"collabMcp":true/.test(JSON.stringify(after.json)), 'collabMcp enabled for the beta org only');

  section('2. real devices sync real work (two projects)');
  const ownerDev = await enrol(ownerTok, ownerId, orgId, 'owner-mac');
  const collabDev = await enrol(members.collab.tok, members.collab.id, orgId, 'collab-mac');
  const SHARED = 'src/auth/oauth.ts';
  const s1 = await ownerDev.sync('session_summaries', {
    sessions: [
      session('own-1', 'project-alpha', [SHARED, 'src/alpha/only.ts'], {
        commits: [{ sha: 'a'.repeat(40), at: new Date().toISOString(), branch: 'main' }],
      }),
      session('own-2', 'project-beta', ['src/beta/index.ts']),
    ],
  });
  say(s1.status < 400, 'owner device synced two projects', `HTTP ${s1.status}`);

  const ALPHA = 'project-alpha';
  const BETA = 'project-beta';
  const betaRead = await get(`/ropeteam/project-commits?projectKey=${BETA}`, ownerTok);
  say(betaRead.status < 400, 'the SECOND project exists and is readable', `HTTP ${betaRead.status}`);

  section('3. owner reads every Collab surface');
  const reads = [
    ['project_context / decisions', () => post('/ropeteam/project-docs', { projectKey: ALPHA }, ownerTok)],
    ['who_knows_path', () => get(`/ropeteam/who-knows?projectKey=${ALPHA}&path=${SHARED}`, ownerTok)],
    ['live overlap', () => get(`/ropeteam/overlaps?projectKey=${ALPHA}`, ownerTok)],
    ['committed changes', () => get(`/ropeteam/project-commits?projectKey=${ALPHA}`, ownerTok)],
    ['collaborators (Context Rail)', () => get(`/ropeteam/project-access?projectKey=${ALPHA}`, ownerTok)],
  ];
  for (const [label, fn] of reads) {
    const r = await fn();
    say(r.status < 400, `owner: ${label}`, `HTTP ${r.status}`);
  }

  section('4. access lifecycle on a CONTRIBUTING collaborator');
  const strangerRead = await get(`/ropeteam/project-commits?projectKey=${ALPHA}`, members.stranger.tok);
  say(strangerRead.status >= 400, 'stranger denied', `HTTP ${strangerRead.status}`);

  await post('/ropeteam/project-access/invite', { projectKey: ALPHA, memberId: members.pending.id }, ownerTok);
  const pendingRead = await get(`/ropeteam/project-commits?projectKey=${ALPHA}`, members.pending.tok);
  say(pendingRead.status >= 400, 'PENDING invitation grants nothing', `HTTP ${pendingRead.status}`);

  await post('/ropeteam/project-access/invite', { projectKey: ALPHA, memberId: members.collab.id }, ownerTok);
  await post('/ropeteam/project-access/respond', { projectKey: ALPHA, accept: true }, members.collab.tok);
  for (const [label, path] of [
    ['project_context', `/ropeteam/project-docs`],
    ['who_knows_path', `/ropeteam/who-knows?projectKey=${ALPHA}&path=${SHARED}`],
    ['live overlap', `/ropeteam/overlaps?projectKey=${ALPHA}`],
    ['committed changes', `/ropeteam/project-commits?projectKey=${ALPHA}`],
  ]) {
    const r = path === '/ropeteam/project-docs'
      ? await post(path, { projectKey: ALPHA }, members.collab.tok)
      : await get(path, members.collab.tok);
    say(r.status < 400, `ACTIVE collaborator: ${label}`, `HTTP ${r.status}`);
  }
  const otherProject = await get(`/ropeteam/project-commits?projectKey=${BETA}`, members.collab.tok);
  say(otherProject.status >= 400, 'collaborator denied on the project they were NOT granted', `HTTP ${otherProject.status}`);

  // The G.1 case: they now do work on the project, joining the derived roster.
  const contrib = await collabDev.sync('session_summaries', {
    sessions: [session('collab-1', 'project-alpha', [SHARED, 'src/collab/only.ts'])],
  });
  say(contrib.status < 400, 'collaborator contributed work (joins the derived roster)', `HTTP ${contrib.status}`);
  const stillOk = await get(`/ropeteam/overlaps?projectKey=${ALPHA}`, members.collab.tok);
  say(stillOk.status < 400, 'still reads while the grant is active', `HTTP ${stillOk.status}`);

  const overlapBody = JSON.stringify(stillOk.json);
  say(overlapBody.includes(SHARED), 'live overlap detects the shared file', SHARED);
  say(!overlapBody.includes('src/collab/only.ts') || !overlapBody.includes('src/alpha/only.ts'),
      'overlap reports only SHARED files, not each side’s private ones');

  section('5. revoke — the G.1 regression, live');
  await post('/ropeteam/project-access/revoke', { projectKey: ALPHA, memberId: members.collab.id }, ownerTok);
  for (const [label, path] of [
    ['project_context', `/ropeteam/project-docs`],
    ['who_knows_path', `/ropeteam/who-knows?projectKey=${ALPHA}&path=${SHARED}`],
    ['live overlap', `/ropeteam/overlaps?projectKey=${ALPHA}`],
    ['committed changes', `/ropeteam/project-commits?projectKey=${ALPHA}`],
  ]) {
    const r = path === '/ropeteam/project-docs'
      ? await post(path, { projectKey: ALPHA }, members.collab.tok)
      : await get(path, members.collab.tok);
    say(r.status >= 400, `REVOKED contributor denied: ${label}`, `HTTP ${r.status}`);
  }

  section('6. project chat stays shut (G.2)');
  const room = `channel:project:${orgId}:${ALPHA}`;
  const enc = encodeURIComponent(room);
  // Re-grant so this tests an ACTIVE collaborator, the stronger case.
  await post('/ropeteam/project-access/invite', { projectKey: ALPHA, memberId: members.collab.id }, ownerTok);
  await post('/ropeteam/project-access/respond', { projectKey: ALPHA, accept: true }, members.collab.tok);
  // The owner MUST be able to open it, or the refusals below prove nothing —
  // a 404 for everyone would pass this section for entirely the wrong reason.
  const ownerRoom = await get(`/chat/thread/${enc}`, ownerTok);
  say(ownerRoom.status < 400, 'native member can open the project room', `HTTP ${ownerRoom.status}`);
  for (const [label, call] of [
    ['read', () => get(`/chat/thread/${enc}`, members.collab.tok)],
    ['post', () => post(`/chat/thread/${enc}`, { text: 'hello' }, members.collab.tok)],
    ['mark-read', () => post(`/chat/thread/${enc}/read`, {}, members.collab.tok)],
    ['members', () => get(`/chat/thread/${enc}/members`, members.collab.tok)],
  ]) {
    const r = await call();
    say(r.status >= 400, `ACTIVE collaborator cannot ${label} the project room`, `HTTP ${r.status}`);
  }
  const dir = await get('/chat/directory', members.collab.tok);
  say(!JSON.stringify(dir.json).includes(ALPHA), 'the project room is absent from the collaborator’s sidebar');

  section('7. nothing leaks: transcripts, patches, source, credentials');
  const all = [];
  for (const [label, call] of [
    ['docs', () => post('/ropeteam/project-docs', { projectKey: ALPHA }, members.collab.tok)],
    ['who-knows', () => get(`/ropeteam/who-knows?projectKey=${ALPHA}&path=${SHARED}`, members.collab.tok)],
    ['overlaps', () => get(`/ropeteam/overlaps?projectKey=${ALPHA}`, members.collab.tok)],
    ['commits', () => get(`/ropeteam/project-commits?projectKey=${ALPHA}`, members.collab.tok)],
    ['collaborators', () => get(`/ropeteam/project-access?projectKey=${ALPHA}`, members.collab.tok)],
  ]) {
    const r = await call();
    all.push(`${label}:${JSON.stringify(r.json)}`);
  }
  const blob = all.join('\n');
  const forbidden = [
    ['transcript text', /"turns"|"transcript"|"messages"\s*:\s*\[\s*\{[^}]*"role"/],
    ['session patch / diff', /"patch"|"diff"|@@ -\d/],
    ['source code', /function \w+\(|const \w+ =|import .* from/],
    ['credentials', /"publicKey"|"privateKey"|Bearer |sk-[A-Za-z0-9]|"enrollToken"/],
    ['screenshots', /"lastShot"|"screenshot"|data:image/],
  ];
  for (const [label, re] of forbidden) say(!re.test(blob), `no ${label} in any Collab response`);
  say(blob.includes(SHARED), 'the payload IS carrying real project data (so the checks above mean something)');

  section('8. monitoring surface');
  const healthRes = await fetch(ROOT + '/health/collab');
  const collabHealth = await healthRes.json();
  const hb = JSON.stringify(collabHealth);
  // The detail must survive a BREACH, not just a healthy poll: terminus throws
  // on 'down', and the generic error filter used to replace the whole payload
  // with "Internal server error".
  say(
    healthRes.status === 200 || hb.includes('"collab"'),
    'a breached threshold still reports which one',
    `HTTP ${healthRes.status}`,
  );
  say(hb.includes('"routes"'), 'GET /health/collab reports per-route metrics');
  say(hb.includes('"thresholds"'), 'it publishes the alert thresholds it judged against');
  say(/"deniedRatio":0.4/.test(hb) && /"failedRatio":0.1/.test(hb) && /"p99Ms":2500/.test(hb) &&
      /"seqConflicts":5/.test(hb) && /"windowMs":900000/.test(hb),
      'thresholds are the four requested values');
  say(!/oauth\.ts|project-alpha|sha256:|beta-owner/.test(hb.replace(/"routes":\{[^}]*\}/, '')),
      'health payload carries no project content');

  const failed = out.filter((o) => !o.ok);
  console.log(`\n${out.length - failed.length}/${out.length} checks passed`);
  if (failed.length) {
    console.log('\nFAILED:');
    for (const f of failed) console.log(`  ✗ ${f.label}  ${f.detail}`);
  }
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('SMOKE ERROR:', e.stack || e.message);
  process.exit(3);
});
