'use strict';

// Manager Hub — the local-test incarnation of the Rope Team Protocol server.
// A minimal, dependency-free WebSocket server (RFC 6455) bound to loopback
// only. Developer agents publish snapshots + live narration deltas; manager
// dashboards connect as viewers and receive the whole team's state streamed.
//
// Same-machine testing: the main process itself publishes the local
// developer's snapshot each refresh cycle. In a real deployment, remote
// agents connect as clients and publish over the wire instead — the viewer
// side (Manager window) is identical either way.

const http = require('http');
const crypto = require('crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const PORT = 4877;

let server = null;
const viewers = new Set(); // raw sockets of connected dashboards
const team = {};           // devId -> latest snapshot

// ---- WS framing (server → client frames are unmasked) ----
function encodeFrame(str) {
  const data = Buffer.from(str);
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 126; header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function sendTo(sock, obj) { try { sock.write(encodeFrame(JSON.stringify(obj))); } catch {} }
function broadcast(obj) {
  if (!viewers.size) return;
  const frame = encodeFrame(JSON.stringify(obj));
  for (const v of viewers) { try { v.write(frame); } catch {} }
}

function start() {
  if (server) return;
  server = http.createServer((req, res) => {
    if (req.url === '/state') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ team, viewers: viewers.size }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    viewers.add(socket);
    socket.on('data', (buf) => {
      // viewers barely talk: handle close (8) and ping (9) only
      if (!buf.length) return;
      const op = buf[0] & 0x0f;
      if (op === 8) { viewers.delete(socket); try { socket.end(); } catch {} }
      else if (op === 9) { try { socket.write(Buffer.from([0x8a, 0])); } catch {} }
    });
    const drop = () => viewers.delete(socket);
    socket.on('close', drop);
    socket.on('error', drop);
    socket.on('end', drop);
    sendTo(socket, { type: 'hello', team });
  });
  server.on('error', () => {}); // port in use → another instance hosts the hub
  server.listen(PORT, '127.0.0.1');
}

// ---- publishing ----
function publishDev(dev) {
  if (!dev || !dev.id) return;
  team[dev.id] = dev;
  broadcast({ type: 'dev', dev });
}

// Live narration delta (streamed as the model generates it).
function publishLive(devId, text, done) {
  broadcast({ type: 'live', devId, text, done: !!done });
}

// ---- local snapshot builder (same-machine agent → hub) ----
const DAY = 24 * 3600e3;

function sumWindow(records, inputs, fromMs, toMs) {
  const out = { cost: 0, tokens: 0, requests: 0, words: 0, prompts: 0 };
  for (const r of records) {
    if (!r.timestamp) continue;
    const t = new Date(r.timestamp).getTime();
    if (t >= fromMs && t < toMs) { out.cost += r.cost; out.tokens += r.totalTokens; out.requests += 1; }
  }
  for (const inp of inputs || []) {
    if (!inp.timestamp) continue;
    const t = new Date(inp.timestamp).getTime();
    if (t >= fromMs && t < toMs) { out.words += inp.words || 0; out.prompts += 1; }
  }
  out.cost = Number(out.cost.toFixed(2));
  return out;
}

function topSessions(sessions, fromMs, toMs, n = 3) {
  return sessions
    .filter((s) => (s.agentKind || 'main') === 'main' && s.lastTs)
    .filter((s) => {
      const t = new Date(s.lastTs).getTime();
      return t >= fromMs && t < toMs;
    })
    .sort((a, b) => b.cost - a.cost)
    .slice(0, n)
    .map((s) => ({ title: s.title, project: s.projectName || s.project, source: s.source, cost: Number(s.cost.toFixed(2)) }));
}

function snapshotFromLocal(records, sessions, inputs, name) {
  const now = Date.now();
  const today0 = new Date(); today0.setHours(0, 0, 0, 0);
  const t0 = today0.getTime();
  // Calendar-aligned starts, mirroring sync.cjs `weekStartMs`/`monthStartMs`
  // so the LAN hub snapshot and the cloud sync mean the same thing by
  // "this week". Kept alongside the rolling week/month, never replacing them.
  const weekStart = new Date(today0);
  weekStart.setDate(weekStart.getDate() - ((today0.getDay() + 6) % 7)); // Monday = 0
  const w0 = weekStart.getTime();
  const m0 = new Date(today0.getFullYear(), today0.getMonth(), 1).getTime();

  // Live: the newest live sitting across sessions.
  let live = null;
  let lastActivity = 0;
  for (const s of sessions) {
    if ((s.agentKind || 'main') !== 'main') continue;
    if (s.lastTs) lastActivity = Math.max(lastActivity, new Date(s.lastTs).getTime());
    const si = (s.sittings || [])[0];
    if (si?.live && (!live || (si.endTs || '') > (live.endTs || ''))) {
      live = {
        project: s.projectName || s.project,
        sessionId: s.id,
        text: si.liveSummary || si.overview || '', // a summary or nothing — never the raw title
        trail: (si.liveTrail || []).slice(-3),
        startTs: si.startTs, endTs: si.endTs,
        tokens: si.tokens, cost: Number(si.cost.toFixed(2)),
      };
    }
  }

  // 7-day token trail for the per-developer chart: the DevCard day-picker offers
  // one option per day present in the trail, so a 24h cap left it with only
  // Today/Yesterday. 7 days of hourly points stays well under the -400 cap below.
  const trail = [];
  for (const s of sessions) {
    if ((s.agentKind || 'main') !== 'main') continue;
    for (const si of s.sittings || []) {
      for (const p of si.tokenTrail || []) {
        const t = new Date(p.t).getTime();
        if (now - t <= 7 * DAY) trail.push({ t: p.t, tok: p.tok, label: p.label });
      }
    }
  }
  trail.sort((a, b) => (a.t || '').localeCompare(b.t || ''));

  // Latest build screenshot.
  let lastShot = null;
  for (const s of sessions) {
    for (const v of s.visuals || []) {
      if (!lastShot || (v.ts || '') > (lastShot.ts || '')) lastShot = v;
    }
  }

  const status = live ? 'active' : (now - lastActivity < 2 * 3600e3 ? 'idle' : 'away');

  // Full recent-session list for the own-card modal (MemberDetail reads
  // dev.sessions). This is the LOCAL own view — the user seeing THEIR OWN data —
  // so titles are shown in full, ungated: safeTitle's placeholder only applies to
  // summaries SENT to other people. Shape mirrors the backend SessionSummary the
  // modal already renders (sessionId/title/project/source/startedAt/costUsd).
  const recentSessions = sessions
    .filter((s) => (s.agentKind || 'main') === 'main')
    .sort((a, b) => (b.lastTs || '').localeCompare(a.lastTs || ''))
    .slice(0, 30)
    .map((s) => ({
      sessionId: s.id,
      title: s.title,
      description: s.description,
      project: s.projectName || s.project,
      source: s.source, // 'code' | 'cowork' — drives the Cowork tag
      startedAt: s.firstTs,
      endedAt: s.lastTs,
      tokens: { total: s.tokens },
      costUsd: Number(s.cost.toFixed(2)),
      // The build shot attachSyncShots decorated (newest per session, ≤8
      // sessions). The web reads the synced copy of this same field; without
      // it the OWN report and story showed no screenshots while the manager's
      // web view of the same member did.
      shot: s.shot,
    }));

  return {
    id: name || 'developer',
    name: name || 'developer',
    status,
    lastActivity: lastActivity ? new Date(lastActivity).toISOString() : null,
    live,
    sessions: recentSessions,
    trail: trail.slice(-400),
    lastShot,
    windows: {
      today: { ...sumWindow(records, inputs, t0, now + 1), sessions: topSessions(sessions, t0, now + 1) },
      yesterday: { ...sumWindow(records, inputs, t0 - DAY, t0), sessions: topSessions(sessions, t0 - DAY, t0) },
      week: { ...sumWindow(records, inputs, now - 7 * DAY, now + 1), sessions: topSessions(sessions, now - 7 * DAY, now + 1) },
      month: { ...sumWindow(records, inputs, now - 30 * DAY, now + 1), sessions: topSessions(sessions, now - 30 * DAY, now + 1) },
      weekCalendar: { ...sumWindow(records, inputs, w0, now + 1), sessions: topSessions(sessions, w0, now + 1) },
      monthCalendar: { ...sumWindow(records, inputs, m0, now + 1), sessions: topSessions(sessions, m0, now + 1) },
    },
    updatedAt: new Date().toISOString(),
  };
}

module.exports = { start, publishDev, publishLive, snapshotFromLocal };
