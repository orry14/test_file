import { beforeEach, afterEach, describe, expect, it } from '@jest/globals';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';
import { TASK_EVENTS, type TaskEventPayload } from '../tasks/tasks.events.js';
import { CHAT_EVENTS, type SessionReplyEvent } from '../chat/chat.events.js';
import type { Task } from '../tasks/tasks.types.js';
import { NotificationsListener } from './notifications.listener.js';
import { NotificationsRepository } from './notifications.repository.js';
import { NotificationsService } from './notifications.service.js';

/** Minimal task factory for event payloads. */
function task(over: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Review the auth guard PR',
    notes: '',
    source: 'direct',
    ownerId: 'owner-1',
    createdById: 'assigner-1',
    priority: 'P3',
    status: 'not_started',
    completedAt: null,
    createdAt: '2026-07-16T00:00:00.000Z',
    lastUpdate: '2026-07-16T00:00:00.000Z',
    history: [],
    ...over,
  };
}

/**
 * End-to-end through the real event bus: emit a `task.*` event and assert the
 * listener wrote the right notification via the in-memory repository. Verifies
 * DI wiring + @OnEvent binding + dedupe, no database required.
 */
describe('Notifications event pipeline', () => {
  let app: INestApplication;
  let events: EventEmitter2;
  let notifications: NotificationsService;

  // Fakes for the services the listener reads (name lookups + fan-out audience).
  const usersFake = {
    findByIdOrNull: async (id: string) => ({ id, name: `Name(${id})`, email: `${id}@x.com` }),
    listActiveAdminIds: async () => ['admin-1'],
  };
  const teamsFake = {
    managerIdsOfTeam: async (_teamId: string) => ['manager-1'],
  };

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        NotificationsService,
        NotificationsListener,
        NotificationsRepository,
        { provide: UsersService, useValue: usersFake },
        { provide: TeamsService, useValue: teamsFake },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init(); // triggers @OnEvent discovery
    events = app.get(EventEmitter2);
    notifications = app.get(NotificationsService);
  });

  afterEach(async () => {
    await app?.close();
  });

  /** emit() is fire-and-forget; give async listeners a tick to settle. */
  const flush = () => new Promise((r) => setTimeout(r, 20));

  it('a session-thread reply reaches the session owner, once per thread', async () => {
    const reply = (fromId: string, preview: string): SessionReplyEvent => ({
      orgId: 'org-1',
      threadKey: 'session:owner-1:sess-9',
      sessionId: 'sess-9',
      ownerId: 'owner-1',
      fromId,
      preview,
    });
    events.emit(CHAT_EVENTS.SESSION_REPLY, reply('peer-1', 'looks great'));
    await flush();
    const inbox = await notifications.list('owner-1');
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ kind: 'session_reply', read: false });
    expect(inbox[0].body).toContain('Name(peer-1)');
    expect(inbox[0].link).toBe('/chat/session%3Aowner-1%3Asess-9');
    // A second reply on the SAME thread resurfaces the row, never piles up.
    events.emit(CHAT_EVENTS.SESSION_REPLY, reply('peer-2', 'one nit'));
    await flush();
    expect(await notifications.list('owner-1')).toHaveLength(1);
  });

  it('task.assigned notifies the assignee', async () => {
    events.emit(TASK_EVENTS.ASSIGNED, {
      task: task({ ownerId: 'owner-1', createdById: 'assigner-1' }),
      actorId: 'assigner-1',
    } satisfies TaskEventPayload);
    await flush();

    const inbox = await notifications.list('owner-1');
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ kind: 'task_assigned', tone: 'primary', read: false });
    expect(inbox[0].body).toContain('Name(assigner-1)');
    expect(await notifications.countUnread('owner-1')).toBe(1);
  });

  it('task.submitted notifies the assigner, not the actor', async () => {
    events.emit(TASK_EVENTS.SUBMITTED, {
      task: task({ ownerId: 'owner-1', createdById: 'assigner-1' }),
      actorId: 'owner-1',
    });
    await flush();
    expect(await notifications.countUnread('assigner-1')).toBe(1);
    expect(await notifications.countUnread('owner-1')).toBe(0);
  });

  it('task.blocked fans out to team managers + admins, excluding actor and owner', async () => {
    events.emit(TASK_EVENTS.BLOCKED, {
      task: task({ ownerId: 'owner-1', teamId: 'team-1' }),
      actorId: 'owner-1',
    });
    await flush();
    // recipients = {manager-1, admin-1} minus actor/owner(owner-1) = both stay
    expect(await notifications.countUnread('manager-1')).toBe(1);
    expect(await notifications.countUnread('admin-1')).toBe(1);
    expect(await notifications.countUnread('owner-1')).toBe(0);
  });

  it('re-emitting the same blocked task dedupes instead of stacking', async () => {
    const payload = { task: task({ ownerId: 'owner-1', teamId: 'team-1' }), actorId: 'owner-1' };
    events.emit(TASK_EVENTS.BLOCKED, payload);
    await flush();
    events.emit(TASK_EVENTS.BLOCKED, payload);
    await flush();
    // Still one row per recipient, re-surfaced (not two).
    expect(await notifications.list('manager-1')).toHaveLength(1);
  });

  it('markAllRead clears the badge', async () => {
    events.emit(TASK_EVENTS.ASSIGNED, {
      task: task({ ownerId: 'owner-1' }),
      actorId: 'assigner-1',
    });
    await flush();
    await notifications.markAllRead('owner-1');
    expect(await notifications.countUnread('owner-1')).toBe(0);
  });
});
