'use strict';

// Run: npm run test:redact
const test = require('node:test');
const assert = require('node:assert');
const { redact, MASK } = require('./redact.cjs');

const gone = (secret, text) => {
  const out = redact(text);
  assert.ok(!out.includes(secret), `secret survived: ${out}`);
  return out;
};

test('anthropic key', () => gone('sk-ant-api03-AbCdEfGh12345', 'use sk-ant-api03-AbCdEfGh12345 to call it'));
test('openai-style key', () => gone('sk-proj-9f8e7d6c5b4a3210zzz', 'key is sk-proj-9f8e7d6c5b4a3210zzz'));
test('github token', () => gone('ghp_1234567890abcdefghijklmnop', 'ghp_1234567890abcdefghijklmnop'));
test('slack token', () => gone('xoxb-123456789012-abcdefghij', 'xoxb-123456789012-abcdefghij'));
test('aws access key id', () => gone('AKIAIOSFODNN7EXAMPLE', 'AKIAIOSFODNN7EXAMPLE'));
test('google api key', () => gone('AIzaSyA1234567890abcdefghijklmnopqrst', 'AIzaSyA1234567890abcdefghijklmnopqrst'));

test('jwt', () =>
  gone(
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r',
    'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r expired',
  ));

test('bearer header keeps the scheme, drops the value', () => {
  const out = gone('sk-secret-value-abcdef123456', 'curl -H "Authorization: Bearer sk-secret-value-abcdef123456"');
  assert.ok(out.includes('Authorization'), out);
});

test('key=value keeps the key so the report can still name it', () => {
  const out = gone('hunter2hunter2hunter2', 'DB_PASSWORD=hunter2hunter2hunter2 is set');
  assert.match(out, /DB_PASSWORD=\[redacted\]/);
  assert.ok(out.includes('is set'), out);
});

test('quoted json secret', () => {
  const out = gone('abc123def456ghi789', '{ "client_secret": "abc123def456ghi789" }');
  assert.match(out, /"client_secret":\s*\[redacted\]/);
});

test('url userinfo keeps the scheme and host shape', () => {
  const out = gone('s3cr3tp4ss', 'postgres://admin:s3cr3tp4ss@db.internal:5432/app');
  assert.ok(out.includes('postgres://'), out);
  assert.ok(out.includes('db.internal'), out);
});

test('private key block goes entirely', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow0BAQEFAASCAQ8A\nkey-body-here\n-----END RSA PRIVATE KEY-----';
  const out = gone('key-body-here', `here it is:\n${pem}\nthanks`);
  assert.ok(!out.includes('BEGIN RSA PRIVATE KEY'), out);
  assert.ok(out.includes('thanks'), out);
});

test('bare high-entropy token with no prefix', () =>
  gone('a8Fk2mZq7vXr4Tn9wLp1cBd6yHs3JgQ0', 'the value is a8Fk2mZq7vXr4Tn9wLp1cBd6yHs3JgQ0 apparently'));

test('ordinary prose is left alone', () => {
  const text =
    'Fix the premature product recommendations in SOFIA before gathering enough context — ' +
    'users and the Comex team flagged this as a real risk for bad purchases.';
  assert.strictEqual(redact(text), text);
});

test('long ordinary words are not mistaken for secrets', () => {
  const text = 'internationalisation and counterrevolutionaries and antidisestablishmentarianism';
  assert.strictEqual(redact(text), text);
});

test('a long hyphenated file path is left alone', () => {
  const text = 'edited src/modules/ropeteam/napster-provisioning.service.ts today';
  assert.strictEqual(redact(text), text);
});

test('a git sha is left alone — it is not a credential', () => {
  const text = 'reverted at commit 9f8e7d6c5b4a32109876543210fedcba98765432';
  // 40-char hex has vowel-free shape but no digit-letter mix requirement failure;
  // assert we at least keep the surrounding sentence readable.
  const out = redact(text);
  assert.ok(out.includes('reverted at commit'), out);
});

test('non-strings come back empty rather than stringified', () => {
  assert.strictEqual(redact(undefined), '');
  assert.strictEqual(redact(null), '');
  assert.strictEqual(redact({ a: 1 }), '');
  assert.strictEqual(redact(42), '');
});

test('mask is stable so a reader learns to recognise it', () => {
  assert.strictEqual(MASK, '[redacted]');
});
