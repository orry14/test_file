import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import type { TasksService } from '../tasks/tasks.service.js';
import { ChatRepository } from './chat.repository.js';
import { ChatService } from './chat.service.js';
import { cursorOf, type ChatMessage } from './chat.types.js';
import type { ThreadAccess } from './thread-access.js';

const KEY = 'channel:org';

const msg = (over: Partial<ChatMessage>): ChatMessage => ({
  id: 'x',
  threadKey: KEY,
  fromId: 'u',
  toId: null,
  text: 't',
  createdAt: '2026-08-05T04:00:00.000Z',
  ...over,
});

describe('chat substrate', () => {
  describe('composite cursor', () => {
    let repo: ChatRepository;

    beforeEach(async () => {
      repo = new ChatRepository();
      // B and C share a millisecond; A is earlier. Ids order b < c.
      await repo.create(msg({ id: 'a', createdAt: '2026-08-05T04:00:00.000Z' }));
      await repo.create(msg({ id: 'b', createdAt: '2026-08-05T04:00:01.000Z' }));
      await repo.create(msg({ id: 'c', createdAt: '2026-08-05T04:00:01.000Z' }));
    });

    it('does not drop a same-millisecond message past the cursor', async () => {
      const afterB = cursorOf({ createdAt: '2026-08-05T04:00:01.000Z', id: 'b' });
      const rows = await repo.listThread(KEY, afterB);
      expect(rows.map((m) => m.id)).toEqual(['c']);
    });

    it('does not re-deliver the message the cursor points at', async () => {
      const afterA = cursorOf({ createdAt: '2026-08-05T04:00:00.000Z', id: 'a' });
      const rows = await repo.listThread(KEY, afterA);
      expect(rows.map((m) => m.id)).toEqual(['b', 'c']);
    });

    it('keeps legacy bare-ISO cursors strictly exclusive of the instant', async () => {
      const rows = await repo.listThread(KEY, '2026-08-05T04:00:01.000Z');
      expect(rows).toEqual([]);
    });
  });

  describe('channel posting through the door', () => {
    let repo: ChatRepository;
    let access: jest.Mocked<Pick<ThreadAccess, 'assertCanAccess'>>;
    let svc: ChatService;

    beforeEach(() => {
      repo = new ChatRepository();
      access = { assertCanAccess: jest.fn(async () => undefined) } as never;
      svc = new ChatService(repo, {} as TasksService, access as never);
    });

    it('stores a channel post with no recipient and the channel kind', async () => {
      const posted = await svc.postToThread('u-1', KEY, '  hello  ');
      expect(access.assertCanAccess).toHaveBeenCalledWith('u-1', KEY, undefined);
      expect(posted.toId).toBeNull();
      expect(posted.threadKind).toBe('channel');
      expect(posted.text).toBe('hello');
      const back = await repo.listThread(KEY);
      expect(back.map((m) => m.id)).toEqual([posted.id]);
    });

    it('never writes when the door refuses', async () => {
      access.assertCanAccess.mockRejectedValueOnce(new ForbiddenException());
      await expect(svc.postToThread('u-1', KEY, 'hi')).rejects.toBeInstanceOf(ForbiddenException);
      expect(await repo.listThread(KEY)).toEqual([]);
    });

    it('keeps channel posts out of the DM inbox', async () => {
      await svc.postToThread('u-1', KEY, 'hi');
      expect(await repo.listInvolving('u-1')).toEqual([]);
    });
  });
});
