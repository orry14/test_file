import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'fs';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { TasksService } from '../tasks/tasks.service.js';
import { runInOrg } from '../../common/context/org-context.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { InProcessChatStreamBus, type ChatStreamEvent } from './chat-stream.bus.js';
import { ChatRepository } from './chat.repository.js';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ChatService } from './chat.service.js';
import { reactionId } from './chat.types.js';
import type { ThreadAccess } from './thread-access.js';

const KEY = 'channel:org-test:org';
const OTHER = 'channel:org-test:managers';
const TEST_ORG = 'org-test';

const stubTeams = { listTeammateIds: async () => new Set<string>() } as never;
const stubUsers = {
  findByIdOrNull: async () => null,
  findManyByIds: async () => new Map(),
  listHiddenFromPeers: async () => new Set<string>(),
} as never;

const inOrg = (name: string, fn: () => Promise<void>): void =>
  it(name, () => runInOrg({ orgId: TEST_ORG, userId: 'u-1', role: 'member' as OrgRole }, fn));

describe('reactions', () => {
  let repo: ChatRepository;
  let svc: ChatService;
  let bus: InProcessChatStreamBus;
  let access: { assertCanAccess: jest.Mock };

  beforeEach(() => {
    repo = new ChatRepository();
    bus = new InProcessChatStreamBus();
    access = { assertCanAccess: jest.fn(async () => undefined) };
    svc = new ChatService(
      repo,
      {} as TasksService,
      access as unknown as ThreadAccess,
      stubTeams,
      stubUsers,
      bus,
      new EventEmitter2(),
    );
  });

  inOrg('the same call adds and then removes — that is what a pill click means', async () => {
    const m = await svc.postToThread('u-1', KEY, 'hello');

    const on = await svc.react('u-2', KEY, m.id, '👍');
    expect(on.reactions).toEqual([{ emoji: '👍', count: 1, mine: true, userIds: ['u-2'] }]);

    const off = await svc.react('u-2', KEY, m.id, '👍');
    expect(off.reactions).toEqual([]);
  });

  inOrg('reacting twice from the same person is one reaction, not two', async () => {
    // The id is derived from (message, person, emoji), so a double click is the
    // same write twice rather than a second row.
    const m = await svc.postToThread('u-1', KEY, 'hello');
    await svc.react('u-2', KEY, m.id, '🎉');
    await svc.react('u-3', KEY, m.id, '🎉');
    await svc.react('u-3', KEY, m.id, '🎉'); // toggles u-3 back off

    // u-3 toggled their own off; u-2's survives. One row remains, not three.
    const [read] = await svc.readThread('u-2', KEY);
    expect(read.reactions).toEqual([{ emoji: '🎉', count: 1, mine: true, userIds: ['u-2'] }]);
    const [asStranger] = await svc.readThread('u-9', KEY);
    expect(asStranger.reactions).toEqual([
      { emoji: '🎉', count: 1, mine: false, userIds: ['u-2'] },
    ]);
  });

  inOrg('`mine` is per reader, never shared', async () => {
    const m = await svc.postToThread('u-1', KEY, 'hello');
    await svc.react('u-2', KEY, m.id, '👍');

    const [asReactor] = await svc.readThread('u-2', KEY);
    const [asOther] = await svc.readThread('u-9', KEY);
    expect(asReactor.reactions?.[0].mine).toBe(true);
    expect(asOther.reactions?.[0].mine).toBe(false);
  });

  inOrg('the broadcast carries counts only, never who reacted', async () => {
    // `mine` cannot be fanned out: it would be a lie for every other reader,
    // and naming the reactor would leak more than the tally does.
    const seen: ChatStreamEvent[] = [];
    bus.subscribe((e) => seen.push(e));
    const m = await svc.postToThread('u-1', KEY, 'hello');
    await svc.react('u-2', KEY, m.id, '👍');

    const evt = seen.find((e) => e.kind === 'reaction');
    expect(evt?.reaction?.messageId).toBe(m.id);
    expect(evt?.reaction?.reactions).toEqual([{ emoji: '👍', count: 1 }]);
    expect(JSON.stringify(evt)).not.toContain('u-2');
    expect(JSON.stringify(evt)).not.toContain('mine');
  });

  inOrg('reacting goes through the thread door, exactly as posting does', async () => {
    // Without this a signed device could decorate messages in a channel it may
    // not read, and the tally coming back would confirm the message exists.
    const m = await svc.postToThread('u-1', KEY, 'hello');
    access.assertCanAccess.mockImplementationOnce(async () => {
      throw new ForbiddenException('no');
    });
    await expect(svc.react('u-9', KEY, m.id, '👍')).rejects.toThrow(ForbiddenException);
  });

  inOrg('a message in another thread cannot be reached with a valid key', async () => {
    const elsewhere = await svc.postToThread('u-1', OTHER, 'secret');
    await expect(svc.react('u-2', KEY, elsewhere.id, '👍')).rejects.toThrow(NotFoundException);
  });

  inOrg('an empty emoji is refused rather than stored', async () => {
    const m = await svc.postToThread('u-1', KEY, 'hello');
    await expect(svc.react('u-2', KEY, m.id, '   ')).rejects.toThrow();
  });

  it('the id carries no NUL — Postgres refuses one in a text column', () => {
    // This shipped: joining on U+0000 made every reaction 500 with
    // `invalid byte sequence for encoding "UTF8": 0x00`, while these tests
    // passed because a Map stores anything.
    const id = reactionId('m-1', 'u-1', '👍');
    expect(id.includes('\u0000')).toBe(false);
    expect(id.includes('\u001f')).toBe(true);
  });

  it('the id is derived from the three parts, so it can never be anything else', () => {
    expect(reactionId('m', 'u', '👍')).toBe('mu👍');
    // Distinct parts must not be able to collide into one id.
    expect(reactionId('a', 'bc', '👍')).not.toBe(reactionId('ab', 'c', '👍'));
  });
});

describe('threads', () => {
  let repo: ChatRepository;
  let svc: ChatService;
  let access: { assertCanAccess: jest.Mock };

  beforeEach(() => {
    repo = new ChatRepository();
    access = { assertCanAccess: jest.fn(async () => undefined) };
    svc = new ChatService(
      repo,
      {} as TasksService,
      access as unknown as ThreadAccess,
      stubTeams,
      stubUsers,
      new InProcessChatStreamBus(),
      new EventEmitter2(),
    );
  });

  inOrg('a parent carries its reply count and the time of the last one', async () => {
    const parent = await svc.postToThread('u-1', KEY, 'question');
    await svc.postToThread('u-2', KEY, 'answer one', { replyTo: parent.id });
    const last = await svc.postToThread('u-3', KEY, 'answer two', { replyTo: parent.id });

    const read = await svc.readThread('u-1', KEY);
    const seen = read.find((m) => m.id === parent.id);
    expect(seen?.replyCount).toBe(2);
    expect(seen?.lastReplyAt).toBe(last.createdAt);
  });

  inOrg('a message with no replies claims none', async () => {
    await svc.postToThread('u-1', KEY, 'alone');
    const [only] = await svc.readThread('u-1', KEY);
    expect(only.replyCount).toBeUndefined();
  });

  inOrg('the replies themselves come back oldest first', async () => {
    const parent = await svc.postToThread('u-1', KEY, 'question');
    const a = await svc.postToThread('u-2', KEY, 'first', { replyTo: parent.id });
    const b = await svc.postToThread('u-3', KEY, 'second', { replyTo: parent.id });

    const replies = await svc.readReplies('u-1', KEY, parent.id);
    expect(replies.map((r) => r.id)).toEqual([a.id, b.id]);
  });

  inOrg('replies are gated by the parent thread door', async () => {
    const parent = await svc.postToThread('u-1', KEY, 'question');
    access.assertCanAccess.mockImplementationOnce(async () => {
      throw new ForbiddenException('no');
    });
    await expect(svc.readReplies('u-9', KEY, parent.id)).rejects.toThrow(ForbiddenException);
  });

  inOrg('a reaction on a reply is counted on the reply, not the parent', async () => {
    const parent = await svc.postToThread('u-1', KEY, 'question');
    const reply = await svc.postToThread('u-2', KEY, 'answer', { replyTo: parent.id });
    await svc.react('u-3', KEY, reply.id, '✅');

    const [seenReply] = await svc.readReplies('u-1', KEY, parent.id);
    expect(seenReply.reactions).toEqual([{ emoji: '✅', count: 1, mine: false, userIds: ['u-3'] }]);

    const seenParent = (await svc.readThread('u-1', KEY)).find((m) => m.id === parent.id);
    expect(seenParent?.reactions).toBeUndefined();
  });
});

describe('what a reaction may and may not reveal', () => {
  // Slack names the reactors on hover, and that is fine: it is information
  // about a MESSAGE. What must never exist is the other direction — a count of
  // how often a PERSON is reacted to, which is a ranking of people.
  it('the summary is per message and carries no per-person total', () => {
    const src = readFileSync(new URL('./chat.service.ts', import.meta.url), 'utf8');
    for (const banned of ['reactionsReceived', 'topReactors', 'mostReacted', 'reactionScore']) {
      expect(`${banned}:${src.includes(banned)}`).toBe(`${banned}:false`);
    }
  });
});

describe('a reply belongs to its thread, not to the conversation', () => {
  let repo: ChatRepository;
  let svc: ChatService;

  beforeEach(() => {
    repo = new ChatRepository();
    svc = new ChatService(
      repo,
      {} as TasksService,
      { assertCanAccess: jest.fn(async () => undefined) } as unknown as ThreadAccess,
      stubTeams,
      stubUsers,
      new InProcessChatStreamBus(),
      new EventEmitter2(),
    );
  });

  inOrg('a reply keeps replyTo, so a client can tell it apart', async () => {
    // Losing it stored the reply as an ordinary message, and it then appeared
    // BOTH in the thread pane and inline in the conversation — the duplicate
    // had no parent to hide under. The device door dropped it for weeks.
    const parent = await svc.postToThread('u-1', KEY, 'question');
    const reply = await svc.postToThread('u-2', KEY, 'answer', { replyTo: parent.id });

    expect(reply.replyTo).toBe(parent.id);
    const inThread = await svc.readThread('u-1', KEY);
    expect(inThread.find((m) => m.id === reply.id)?.replyTo).toBe(parent.id);
    expect(inThread.filter((m) => !m.replyTo).map((m) => m.id)).toEqual([parent.id]);
  });
});

describe('editing and deleting your own messages', () => {
  let repo: ChatRepository;
  let svc: ChatService;

  beforeEach(() => {
    repo = new ChatRepository();
    svc = new ChatService(
      repo,
      {} as TasksService,
      { assertCanAccess: jest.fn(async () => undefined) } as unknown as ThreadAccess,
      stubTeams,
      stubUsers,
      new InProcessChatStreamBus(),
      new EventEmitter2(),
    );
  });

  inOrg('an edit marks the message and keeps its place', async () => {
    const m = await svc.postToThread('u-1', KEY, 'frist');
    const edited = await svc.editMessage('u-1', KEY, m.id, 'first');
    expect(edited.text).toBe('first');
    expect(edited.editedAt).toBeTruthy();
    expect(edited.createdAt).toBe(m.createdAt);
  });

  inOrg('only the author may edit — checked against the STORED message', async () => {
    // The id is all a client sends; authorship cannot be taken on trust.
    const m = await svc.postToThread('u-1', KEY, 'mine');
    await expect(svc.editMessage('u-2', KEY, m.id, 'yours')).rejects.toThrow(ForbiddenException);
  });

  inOrg('only the author may delete', async () => {
    const m = await svc.postToThread('u-1', KEY, 'mine');
    await expect(svc.deleteMessage('u-2', KEY, m.id)).rejects.toThrow(ForbiddenException);
  });

  inOrg('a delete is a tombstone — the row stays so cursors hold', async () => {
    // The thread cursor is (createdAt, id). Removing a row mid-page would make
    // a poller skip whatever shared its millisecond.
    const a = await svc.postToThread('u-1', KEY, 'one');
    await svc.postToThread('u-1', KEY, 'two');
    await svc.deleteMessage('u-1', KEY, a.id);

    const read = await svc.readThread('u-1', KEY);
    expect(read.length).toBe(2);
    const gone = read.find((m) => m.id === a.id);
    expect(gone?.deletedAt).toBeTruthy();
    expect(gone?.text).toBe('');
  });

  inOrg('deleting drops the reactions on it', async () => {
    // They decorate what a message says, and it no longer says anything.
    const m = await svc.postToThread('u-1', KEY, 'hello');
    await svc.react('u-2', KEY, m.id, '👍');
    await svc.deleteMessage('u-1', KEY, m.id);

    const read = await svc.readThread('u-1', KEY);
    expect(read.find((x) => x.id === m.id)?.reactions).toBeUndefined();
  });

  inOrg('a deleted message cannot be edited back into existence', async () => {
    const m = await svc.postToThread('u-1', KEY, 'hello');
    await svc.deleteMessage('u-1', KEY, m.id);
    await expect(svc.editMessage('u-1', KEY, m.id, 'back')).rejects.toThrow(NotFoundException);
  });

  inOrg('deleting twice is not an error', async () => {
    const m = await svc.postToThread('u-1', KEY, 'hello');
    const once = await svc.deleteMessage('u-1', KEY, m.id);
    const twice = await svc.deleteMessage('u-1', KEY, m.id);
    expect(twice.deletedAt).toBe(once.deletedAt);
  });

  inOrg('a message in another thread cannot be reached with a valid key', async () => {
    const elsewhere = await svc.postToThread('u-1', OTHER, 'secret');
    await expect(svc.editMessage('u-1', KEY, elsewhere.id, 'x')).rejects.toThrow(NotFoundException);
    await expect(svc.deleteMessage('u-1', KEY, elsewhere.id)).rejects.toThrow(NotFoundException);
  });
});
