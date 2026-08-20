const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sync = require('./sync.cjs');

// The device protocol requires a STRICTLY increasing `seq` per device, and the
// server refuses `seq <= lastSeq` as a replay (409). Allocation was never the
// risk — nextSeq() is synchronous, so two callers cannot share a number — but
// two signed POSTs in flight at once could ARRIVE out of order, and the lower
// one was then rejected with nothing to retry it. These tests pin the FIFO that
// closes that window: one signed request in flight at a time, sent in the order
// callers asked for.

const SRC = fs.readFileSync(path.join(__dirname, 'sync.cjs'), 'utf8');

/** A data dir with an enrolled identity, so makeEnvelope() can sign. */
function enrolledDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncqueue-'));
  sync.init(dir);
  sync.ensureKeypair();
  sync.setIdentity({ memberId: 'm1', deviceId: 'd1', orgId: 'org1', name: 'T', email: 't@e.com' });
  return dir;
}

const settings = { sync: { enabled: true, endpoint: 'https://example.invalid/api/ropeteam' } };

/**
 * Stands in for DeviceSignatureGuard: enforces the same strictly-increasing
 * seq rule and 409s a stale or replayed envelope. Also records concurrency, so
 * a test can prove the sends were actually serialized rather than merely
 * arriving in order by luck.
 */
function stubServer({ failOn = () => null, delayMs = 0 } = {}) {
  const state = {
    lastSeq: 0,
    seqs: [],          // every seq that reached the "server", in arrival order
    conflicts: [],     // seqs rejected 409
    inFlight: 0,
    maxInFlight: 0,
    calls: 0,
  };
  const transport = async (_url, opts) => {
    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    try {
      const envelope = JSON.parse(opts.body);
      state.calls += 1;
      // Jitter: a longer-running earlier request must still land first, or the
      // queue is not really serializing.
      await new Promise((r) => setTimeout(r, delayMs ? (state.calls % 3) * delayMs : 0));

      const forced = failOn(envelope, state);
      if (forced) {
        return { ok: false, status: forced.status, json: async () => ({ message: forced.message }) };
      }
      if (envelope.seq <= state.lastSeq) {
        state.conflicts.push(envelope.seq);
        return {
          ok: false,
          status: 409,
          json: async () => ({ message: 'seq conflict — stale or replayed envelope' }),
        };
      }
      state.lastSeq = envelope.seq;
      state.seqs.push(envelope.seq);
      return { ok: true, status: 200, json: async () => ({ success: true, data: { teams: [] } }) };
    } finally {
      state.inFlight -= 1;
    }
  };
  return { state, transport };
}

test('the protocol is unchanged: seq is still write-ahead and signature-covered', () => {
  // The queue must not have been "fixed" by weakening the thing it protects.
  assert.ok(SRC.includes('fs.fsyncSync(fd)'), 'nextSeq must still persist before send');
  assert.ok(
    SRC.includes("[envelope.memberId, ident.orgId, envelope.seq, envelope.issuedAt, envelope.contentHash].join('|')"),
    'the signed message must still cover seq',
  );
  assert.ok(SRC.includes('SYNC_PROTOCOL_VERSION'), 'protocol version must still ride the envelope');
});

test('20 concurrent signed requests: all succeed, strictly increasing, zero 409s, serialized', async () => {
  enrolledDir();
  const { state, transport } = stubServer({ delayMs: 3 });
  sync.setTransportForTests(transport);

  const N = 20;
  const results = await Promise.all(
    Array.from({ length: N }, () => sync.fetchMyTeams({ settings })),
  );

  assert.equal(results.length, N);
  for (const r of results) assert.deepEqual(r, { teams: [] }, 'every request must succeed');

  assert.equal(state.seqs.length, N, 'every request must reach the server');
  assert.deepEqual(state.conflicts, [], 'no request may be rejected as a stale/replayed seq');

  for (let i = 1; i < state.seqs.length; i++) {
    assert.ok(
      state.seqs[i] > state.seqs[i - 1],
      `seq must strictly increase in arrival order, got ${state.seqs[i - 1]} then ${state.seqs[i]}`,
    );
  }

  assert.equal(state.maxInFlight, 1, 'only one signed request may be in flight at a time');
});

test('without the queue this exact scenario fails — the stub really does catch reordering', async () => {
  // Guards the guard: if the stub could not detect out-of-order arrival, the
  // test above would pass even with the FIFO removed.
  const { state, transport } = stubServer();
  // Deliberately send 42 before 41, bypassing the queue.
  await transport('u', { body: JSON.stringify({ seq: 42 }) });
  const res = await transport('u', { body: JSON.stringify({ seq: 41 }) });
  assert.equal(res.status, 409);
  assert.deepEqual(state.conflicts, [41]);
});

test('a failed request does not corrupt the queue — later requests still land in order', async () => {
  enrolledDir();
  let n = 0;
  const { state, transport } = stubServer({
    // Fail the 3rd and 4th requests with a server error.
    failOn: () => (++n === 3 || n === 4 ? { status: 500, message: 'boom' } : null),
  });
  sync.setTransportForTests(transport);

  const outcomes = await Promise.allSettled(
    Array.from({ length: 10 }, () => sync.fetchMyTeams({ settings })),
  );

  const rejected = outcomes.filter((o) => o.status === 'rejected');
  const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
  assert.equal(rejected.length, 2, 'the two forced failures must surface to their own callers');
  assert.equal(fulfilled.length, 8, 'every other request must still succeed');
  for (const r of rejected) assert.match(r.reason.message, /500|boom/);

  assert.deepEqual(state.conflicts, [], 'a failure must not push later requests out of order');
  for (let i = 1; i < state.seqs.length; i++) {
    assert.ok(state.seqs[i] > state.seqs[i - 1], 'seq still strictly increasing after a failure');
  }
  assert.equal(state.maxInFlight, 1, 'serialization must survive a failure');
});

test('a rejected request never wedges the queue', async () => {
  enrolledDir();
  const { state, transport } = stubServer({
    failOn: (env, s) => (s.calls === 1 ? { status: 503, message: 'unavailable' } : null),
  });
  sync.setTransportForTests(transport);

  await assert.rejects(() => sync.fetchMyTeams({ settings }));
  // The very next call must still run — a swallowed chain, not a dead one.
  const after = await sync.fetchMyTeams({ settings });
  assert.deepEqual(after, { teams: [] });
  assert.equal(state.seqs.length, 1, 'the retry after a failure lands');
});

test('a caller that retries reuses a HIGHER seq, never the failed one', async () => {
  enrolledDir();
  const { state, transport } = stubServer({
    failOn: (env, s) => (s.calls === 1 ? { status: 500, message: 'transient' } : null),
  });
  sync.setTransportForTests(transport);

  const seqsSeen = [];
  const spy = async (url, opts) => {
    seqsSeen.push(JSON.parse(opts.body).seq);
    return transport(url, opts);
  };
  sync.setTransportForTests(spy);

  await assert.rejects(() => sync.fetchMyTeams({ settings }));
  await sync.fetchMyTeams({ settings }); // the caller-level retry
  assert.equal(seqsSeen.length, 2);
  assert.ok(seqsSeen[1] > seqsSeen[0], 'a retry must take a fresh, higher seq — never replay the old one');
  assert.deepEqual(state.conflicts, []);
});

test('ordering holds when callers arrive across ticks, not just in one burst', async () => {
  enrolledDir();
  const { state, transport } = stubServer({ delayMs: 2 });
  sync.setTransportForTests(transport);

  const inflight = [];
  for (let i = 0; i < 12; i++) {
    inflight.push(sync.fetchMyTeams({ settings }));
    if (i % 3 === 0) await new Promise((r) => setImmediate(r));
  }
  await Promise.all(inflight);

  assert.equal(state.seqs.length, 12);
  assert.deepEqual(state.conflicts, []);
  for (let i = 1; i < state.seqs.length; i++) {
    assert.ok(state.seqs[i] > state.seqs[i - 1], 'seq strictly increasing across ticks');
  }
  assert.equal(state.maxInFlight, 1);
});

test('unsigned routes are NOT queued — enrollment must not wait behind sync traffic', () => {
  // requestOtp/enrollWithOtp/enroll carry no seq and must keep using post()
  // directly; queueing them would make sign-in wait on unrelated sync work.
  const queued = SRC.slice(SRC.indexOf('async function postSigned'));
  assert.ok(queued.includes('enqueueSigned'), 'postSigned must go through the FIFO');
  const enrollFn = SRC.slice(SRC.indexOf('async function enroll('), SRC.indexOf('async function enroll(') + 800);
  assert.ok(!enrollFn.includes('enqueueSigned'), 'enroll must not be queued');
});
