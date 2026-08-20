#!/usr/bin/env node
/**
 * Phase G — Collab validation against a REAL Postgres.
 *
 * Everything Collab does has been proven against the in-memory driver. The one
 * layer that has never run is the one the paging fixes live in, so this exists
 * to exercise it: real SQL, real row ceilings, real tenancy.
 *
 * Usage:
 *   DATABASE_URL=postgres://user:pass@host:5432/db \
 *   API=http://localhost:3000/api  node tools/validate-collab-postgres.mjs
 *
 * It is READ-HEAVY and creates its own throwaway org. Point it at a scratch or
 * staging database — never production: step 3 writes ~1200 snapshots.
 */
import { execSync } from 'node:child_process';

const API = process.env.API || 'http://localhost:3000/api';
// Health probes sit OUTSIDE the /api prefix — verified live, and a wrong
// assumption here would report a false failure.
const ROOT = API.replace(/\/api\/?$/, '');
const LOG = process.env.API_LOG || '';
const out = [];
const say = (ok, label, detail = '') => {
  out.push({ ok, label, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? '  — ' + detail : ''}`);
};

const post = (p, body, token) =>
  fetch(API + p, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(body),
  }).then((r) => r.json().then((j) => ({ status: r.status, json: j })));

const get = (p, token) =>
  fetch(API + p, { headers: { authorization: 'Bearer ' + token } }).then((r) =>
    r.json().then((j) => ({ status: r.status, json: j })),
  );

const otp = (email) => {
  if (!LOG) throw new Error('Set API_LOG to the API stdout log so OTPs can be read');
  return execSync(
    `grep -a "OTP for ${email}" ${LOG} | sed 's/\\x1b\\[[0-9;]*m//g' | tail -1 | grep -oE '[0-9]{6}'`,
  )
    .toString()
    .trim();
};

async function login(email) {
  await post('/auth/signup', { email });
  await post('/auth/request-otp', { email });
  await new Promise((r) => setTimeout(r, 1200));
  const v = await post('/auth/verify-otp', { email, otp: otp(email) });
  return { token: v.json.data.accessToken, memberships: v.json.data.memberships || [] };
}

(async () => {
  console.log('\n── 1. the API is actually on Postgres ──');
  const health = await fetch(ROOT + '/health/readiness').then((r) => r.json());
  const driver = JSON.stringify(health).includes('"driver":"memory"') ? 'memory' : 'postgres';
  say(driver === 'postgres', `database driver is postgres`, `saw ${driver}`);
  if (driver !== 'postgres') {
    console.log(
      '\nABORTING: the API is not running on Postgres. Set DATABASE_URL and DB_DRIVER=postgres.',
    );
    process.exit(2);
  }

  console.log('\n── 2. org, members, grants round-trip through SQL ──');
  const a = await login(`collab-a-${Date.now()}@bmuse.in`);
  const slug = `collabval${Date.now()}`;
  const org = (await post('/orgs', { name: 'Collab Validation', slug }, a.token)).json.data.org.id;
  const aTok = (await post('/auth/switch-org', { orgId: org }, a.token)).json.data.accessToken;
  say(!!org, 'org created and read back');

  const bEmail = `collab-b-${Date.now()}@bmuse.in`;
  await post('/users/invite', { email: bEmail, name: 'Collaborator B' }, aTok);
  const b = await login(bEmail);
  const bTok = (await post('/auth/switch-org', { orgId: org }, b.token)).json.data.accessToken;
  const bId = (await get('/me', bTok)).json.data.id;
  say(!!bId, 'second member joined');

  console.log('\n── 3. Collab reads (owner) ──');
  // NOTE: a project only exists once a device has synced sessions for it, so
  // this step assumes the caller seeded one. It reports rather than fabricates.
  const projectKey = process.env.PROJECT_KEY || '';
  if (!projectKey) {
    say(
      false,
      'PROJECT_KEY not set — skipping project reads',
      'enrol a device, sync a session, then re-run with PROJECT_KEY=<key>',
    );
  } else {
    for (const [label, path] of [
      ['project docs (context + decisions)', `/ropeteam/project-docs`],
      ['who-knows', `/ropeteam/who-knows?projectKey=${projectKey}&path=src/auth/oauth.ts`],
      ['overlaps', `/ropeteam/overlaps?projectKey=${projectKey}`],
      ['commits', `/ropeteam/project-commits?projectKey=${projectKey}`],
      ['collaborators', `/ropeteam/project-access?projectKey=${projectKey}`],
    ]) {
      const r = path.startsWith('/ropeteam/project-docs')
        ? await post(path, { projectKey }, aTok)
        : await get(path, aTok);
      say(r.status < 400, `owner reads ${label}`, `HTTP ${r.status}`);
    }

    console.log('\n── 4. access lifecycle: pending → active → revoked ──');
    const denied0 = await get(`/ropeteam/project-commits?projectKey=${projectKey}`, bTok);
    say(denied0.status === 403, 'stranger denied', `HTTP ${denied0.status}`);

    await post('/ropeteam/project-access/invite', { projectKey, memberId: bId }, aTok);
    const pending = await get(`/ropeteam/project-commits?projectKey=${projectKey}`, bTok);
    say(pending.status === 403, 'PENDING invitation grants nothing', `HTTP ${pending.status}`);

    await post('/ropeteam/project-access/respond', { projectKey, accept: true }, bTok);
    const active = await get(`/ropeteam/project-commits?projectKey=${projectKey}`, bTok);
    say(active.status < 400, 'ACTIVE collaborator reads', `HTTP ${active.status}`);

    await post('/ropeteam/project-access/revoke', { projectKey, memberId: bId }, aTok);
    const revoked = await get(`/ropeteam/project-commits?projectKey=${projectKey}`, bTok);
    say(revoked.status === 403, 'REVOKED denied on the next call', `HTTP ${revoked.status}`);

    console.log('\n── 5. rate limits ──');
    let ok = 0,
      limited = 0;
    for (let i = 0; i < 70; i++) {
      const r = await get(`/ropeteam/project-commits?projectKey=${projectKey}`, aTok);
      if (r.status === 429) limited++;
      else if (r.status < 400) ok++;
    }
    say(
      limited > 0 && ok <= 60,
      'context reads rate-limit at 60/min',
      `${ok} ok, ${limited} limited`,
    );
  }

  console.log('\n── 6. metrics + alerts through the existing health surface ──');
  const collab = await fetch(ROOT + '/health/collab').then((r) => r.json());
  const body = JSON.stringify(collab);
  say(body.includes('routes'), 'GET /health/collab reports per-route metrics');
  say(
    !/sha|diff|decision|title|password|token/i.test(body.replace(/"routes"|"status"/g, '')),
    'health payload carries no project content',
  );

  const failed = out.filter((o) => !o.ok);
  console.log(`\n${out.length - failed.length}/${out.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('VALIDATION ERROR:', e.message);
  process.exit(3);
});
