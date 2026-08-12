const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', 'src', p), 'utf8');
const SOCKET = read('lib/chatSocket.ts');
const CHAT = read('components/Chat.tsx');
const APP = read('App.tsx');

// Presence answers "is this person around", and it is only true if the
// connection outlives whatever screen happens to be open. It used to be owned
// by the Chat component, so being "online" meant "is looking at Chat right
// now" — and nobody sits on Chat while they work in Workbench.

test('the connection is a module singleton, not a per-screen object', () => {
  assert.ok(SOCKET.includes('let shared'), 'one shared connection');
  assert.ok(SOCKET.includes('const subscribers = new Set'), 'many subscribers');
  for (const api of ['subscribeChat', 'closeChatSocket', 'chatTyping']) {
    assert.ok(SOCKET.includes(`export function ${api}`) || SOCKET.includes(`export const ${api}`),
      `${api} must be exported`);
  }
});

test('the app shell holds it open for the life of the app', () => {
  // The shell subscribes for the app's whole life. It carries handlers now
  // (unread, chime, notification) — what matters is that it subscribes at all
  // and that nothing but sign-out closes the connection.
  assert.ok(APP.includes('subscribeChat('), 'shell must subscribe');
  assert.ok(APP.includes('closeChatSocket()'), 'only sign-out closes it');
});

test('the Chat screen subscribes and NEVER closes', () => {
  // The whole bug in one line: a component that closes the connection on
  // unmount takes everyone's presence with it.
  assert.ok(CHAT.includes('subscribeChat('), 'Chat must subscribe');
  assert.ok(!CHAT.includes('openChatSocket'), 'Chat must not own a connection');
  assert.ok(!CHAT.includes('socket.close()'), 'Chat must never close the socket');
  assert.ok(!CHAT.includes('closeChatSocket'), 'closing belongs to the shell');
});

test('one bad subscriber cannot silence the others', () => {
  const fan = SOCKET.slice(SOCKET.indexOf('const fanOut ='), SOCKET.indexOf('export function subscribeChat'));
  assert.ok(fan.includes('try {') && fan.includes('catch'), 'fan-out must isolate throws');
  assert.ok(fan.includes('[...subscribers]'), 'iterate a copy — a handler may unsubscribe');
});

test('a late subscriber is told who is already online', () => {
  // Presence is pushed on connect and then only on join/leave. The shell owns
  // the connection, so that first push lands before any screen has subscribed
  // — Chat would otherwise show nobody online until an unrelated person
  // connected. This is the bug that made the indicator look permanently dead.
  assert.ok(SOCKET.includes('let lastPresence'), 'the last roster must be remembered');
  const sub = SOCKET.slice(SOCKET.indexOf('export function subscribeChat'), SOCKET.indexOf('export function closeChatSocket'));
  assert.ok(sub.includes('handlers.onPresence?.(lastPresence)'), 'and replayed to new subscribers');
  assert.ok(SOCKET.includes('lastPresence = []'), 'and cleared when the connection closes');
});

test('session threads never badge, chime or notify — cards are not messages', () => {
  // The shell adds ANY not-mine threadKey to its unread set and chimes; once
  // the session-thread door opened, that hole would have made every card
  // reply dock-badge and bing. The guard must sit before anything else.
  const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.tsx'), 'utf8');
  const onMsg = APP.slice(APP.indexOf('onMessage: (threadKey, message)'), APP.indexOf('onRead:'));
  assert.ok(
    onMsg.includes("threadKey.startsWith('session:')"),
    'the shell must skip session threads before badging',
  );
  const guardAt = onMsg.indexOf("startsWith('session:')");
  const badgeAt = onMsg.indexOf('unreadKeys.add');
  assert.ok(guardAt >= 0 && badgeAt > guardAt, 'the session guard must run before the badge');
});

test('a session_reply notification banners quietly — no chime, no badge', () => {
  const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.tsx'), 'utf8');
  const onNotif = APP.slice(APP.indexOf('onNotification: (n)'), APP.indexOf('onMessage: (threadKey'));
  assert.ok(onNotif.includes("kind !== 'session_reply'"), 'only the session_reply kind banners');
  assert.ok(onNotif.includes('silent: true'), 'the banner is silent');
  assert.ok(!onNotif.includes('chime('), 'no chime');
  assert.ok(!onNotif.includes('unreadKeys'), 'no badge');
});
