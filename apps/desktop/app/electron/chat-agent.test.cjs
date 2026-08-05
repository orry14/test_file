const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const agent = require('./chat-agent.cjs');

const SRC = fs.readFileSync(path.join(__dirname, 'chat-agent.cjs'), 'utf8');

test('recognises being summoned, and only then', () => {
  assert.ok(agent.asked('@ropeteam what shipped this week?'));
  assert.ok(agent.asked('hey @Ropeteam can you check'));
  assert.ok(!agent.asked('the ropeteam api is down'));
  assert.ok(!agent.asked('email me at me@ropeteamx.com'));
});

test('strips the mention so the question is what was asked', () => {
  assert.equal(agent.questionOf('@ropeteam what shipped?'), 'what shipped?');
  assert.equal(agent.questionOf('hey @Ropeteam  check the build'), 'hey check the build');
});

test('ONLY the asker\'s machine answers', async () => {
  // Every teammate's app receives the same message. If each answered, one
  // question would produce N answers and spend N people's tokens.
  const msg = { fromId: 'someone-else', text: '@ropeteam hello', threadKey: 't' };
  assert.equal(await agent.answer(msg, { memberId: 'me' }), null);
});

test('ignores a message that did not summon it', async () => {
  const msg = { fromId: 'me', text: 'just talking', threadKey: 't' };
  assert.equal(await agent.answer(msg, { memberId: 'me' }), null);
});

test('ignores a bare mention with no question', async () => {
  const msg = { fromId: 'me', text: '@ropeteam', threadKey: 't' };
  assert.equal(await agent.answer(msg, { memberId: 'me' }), null);
});

test('runs through claude-cli, which uses the excluded scratch cwd', () => {
  // Not a project directory: an agent answer must never edit files, and must
  // never inflate the member's own work metrics.
  assert.ok(SRC.includes("require('./claude-cli.cjs')"));
  assert.ok(!SRC.includes('cwd:'), 'must not choose its own working directory');
});

test('never feeds a teammate\'s words to a model', () => {
  // S4: a channel someone else can write to is an injection surface. The
  // agent answers the member's OWN message and nothing else.
  assert.ok(
    SRC.includes('message.fromId !== memberId'),
    'must refuse any message the member did not write',
  );
});
