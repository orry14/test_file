import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DigestMailService, markdownToHtml } from './digest-mail.service.js';
import { digestWindowFrom, previousDigestWindowFrom } from './digest-window.js';
import type { DigestCadence } from '../orgs/orgs.types.js';

const APP = 'https://app.ropeteam.ai';

describe('weekly digest email — rendering the one-pager', () => {
  it('renders the headings, bullets and bold the one-pager actually emits', () => {
    const html = markdownToHtml(
      [
        '# Team update — This Week',
        '',
        'A shipping week.',
        '',
        '## What shipped',
        '- **Tenant scoping** (api) — Rajeesh. cross-cutting change',
        '',
        '_Generated from 1 member report._',
      ].join('\n'),
      APP,
    );
    expect(html).toContain('<h1');
    expect(html).toContain('Team update — This Week');
    expect(html).toContain('<h2');
    expect(html).toContain('<ul');
    expect(html).toContain('<strong');
    expect(html).toContain('Tenant scoping');
    expect(html).toContain('<em>Generated from 1 member report.</em>');
  });

  it('escapes member and project names so they cannot inject markup', () => {
    // Names come from user records; a display name is untrusted input.
    const html = markdownToHtml('- **<img src=x onerror=alert(1)>** shipped it', APP);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('closes an open list before the next heading', () => {
    const html = markdownToHtml(['## A', '- one', '', '## B', '- two'].join('\n'), APP);
    // Two lists, both closed — an unclosed <ul> breaks layout in several clients.
    expect(html.match(/<ul/g)).toHaveLength(2);
    expect(html.match(/<\/ul>/g)).toHaveLength(2);
  });

  it('links through to the team story using the configured app url', () => {
    const html = markdownToHtml('# x', 'https://staging.example.com');
    expect(html).toContain('https://staging.example.com/overview');
  });

  it('carries the line about what the scores mean', () => {
    // The email is the surface most likely to be forwarded outside the team, so
    // the framing has to travel with it.
    expect(markdownToHtml('# x', APP)).toContain('Scores describe the work, never the people');
  });
});

describe('weekly digest email — which week it recaps', () => {
  it('reads the closed week, not the hours-old current one', async () => {
    // Sent Monday morning: the current bucket began at midnight and is empty.
    // The email must read the previous bucket and label it as last week.
    const getDigest = jest.fn(async () => ({ headline: 'shipped things', items: [] }));
    const getOnePager = jest.fn(async () => ({ markdown: '# Team update — Last Week' }));
    const sendEmail = jest.fn(async () => undefined);
    const svc = new DigestMailService(
      { sendEmail } as never,
      {
        listAll: async () => [{ id: 'o1', name: 'Acme' }],
        findById: async () => ({ id: 'o1', timezone: 'Asia/Kolkata' }),
      } as never,
      {
        listForOrg: async () => [{ userId: 'u1', email: 'mgr@acme.test', role: 'owner' }],
      } as never,
      { getDigest } as never,
      { getOnePager } as never,
      { isManagerAnywhere: async () => false } as never,
    );

    const res = await svc.tick(true);
    const prevFrom = previousDigestWindowFrom('Asia/Kolkata');

    expect(res.sent).toBe(1);
    expect(getDigest).toHaveBeenCalledWith(prevFrom);
    expect(getOnePager).toHaveBeenCalledWith(
      'u1',
      { from: prevFrom, label: 'Last Week' },
      'owner',
      'previous',
    );
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'Acme — last week' }),
    );
  });
});

describe('digest email — per-recipient cadence', () => {
  const TZ = 'UTC';
  const weeklyFrom = previousDigestWindowFrom(TZ);
  const dailyFrom = digestWindowFrom(TZ);
  // A weekday that is not a Monday, at the send hour — local components so the
  // getDay()/getHours() gate is deterministic regardless of the runner's zone.
  const tuesday8 = new Date(2026, 7, 11, 8, 30);
  const monday8 = new Date(2026, 7, 10, 8, 30);
  const monday9 = new Date(2026, 7, 10, 9, 30);

  type Member = { userId: string; email: string; role: string; digestCadence?: DigestCadence };
  const build = (opts: {
    members: Member[];
    weekly?: unknown;
    daily?: unknown;
    managers?: Set<string>;
  }) => {
    const getDigest = jest.fn(async (from: string) =>
      from === weeklyFrom
        ? (opts.weekly ?? null)
        : from === dailyFrom
          ? (opts.daily ?? null)
          : null,
    );
    const getOnePager = jest.fn(async (_id: string, w: { label: string }) => ({
      markdown: `# ${w.label}`,
    }));
    const sendEmail = jest.fn(async () => undefined);
    const isManagerAnywhere = jest.fn(async (id: string) => !!opts.managers?.has(id));
    const svc = new DigestMailService(
      { sendEmail } as never,
      {
        listAll: async () => [{ id: 'o1', name: 'Acme' }],
        findById: async () => ({ id: 'o1', timezone: TZ }),
      } as never,
      { listForOrg: async () => opts.members } as never,
      { getDigest } as never,
      { getOnePager } as never,
      { isManagerAnywhere } as never,
    );
    clearInterval((svc as unknown as { timer: NodeJS.Timeout }).timer);
    return { svc, getDigest, getOnePager, sendEmail, isManagerAnywhere };
  };

  const some = { headline: 'shipped things', items: [] };

  beforeEach(() => {
    process.env.ROPETEAM_WEEKLY_DIGEST = 'true';
  });
  afterEach(() => {
    delete process.env.ROPETEAM_WEEKLY_DIGEST;
  });

  it('sends a daily recipient the week-in-progress every morning', async () => {
    const { svc, getOnePager, sendEmail } = build({
      members: [{ userId: 'u1', email: 'd@acme.test', role: 'admin', digestCadence: 'daily' }],
      daily: some,
    });
    const res = await svc.tick(false, tuesday8);
    expect(res.sent).toBe(1);
    expect(getOnePager).toHaveBeenCalledWith(
      'u1',
      { from: dailyFrom, label: 'This Week' },
      'admin',
      'current',
    );
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'Acme — this week' }),
    );
  });

  it('stays silent for a weekly recipient on a non-Monday', async () => {
    const { svc, sendEmail } = build({
      members: [{ userId: 'u1', email: 'w@acme.test', role: 'admin', digestCadence: 'weekly' }],
      weekly: some,
    });
    const res = await svc.tick(false, tuesday8);
    expect(res.sent).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('skips the manager scan on a non-Monday when nobody wants daily', async () => {
    const { svc, isManagerAnywhere } = build({
      members: [{ userId: 'u1', email: 'w@acme.test', role: 'member', digestCadence: 'weekly' }],
      weekly: some,
      managers: new Set(['u1']),
    });
    const res = await svc.tick(false, tuesday8);
    expect(res.sent).toBe(0);
    // The whole point of the gate: no per-member manager lookup on a wasted tick.
    expect(isManagerAnywhere).not.toHaveBeenCalled();
  });

  it('treats an unset cadence as weekly', async () => {
    const { svc, getOnePager } = build({
      members: [{ userId: 'u1', email: 'w@acme.test', role: 'admin' }],
      weekly: some,
    });
    const res = await svc.tick(false, monday8);
    expect(res.sent).toBe(1);
    expect(getOnePager).toHaveBeenCalledWith(
      'u1',
      { from: weeklyFrom, label: 'Last Week' },
      'admin',
      'previous',
    );
  });

  it('never mails a recipient who turned it off', async () => {
    const { svc, sendEmail } = build({
      members: [{ userId: 'u1', email: 'o@acme.test', role: 'admin', digestCadence: 'off' }],
      weekly: some,
      daily: some,
    });
    const res = await svc.tick(true);
    expect(res.sent).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('sends both cadences on a Monday, reading each bucket once', async () => {
    const { svc, getDigest, sendEmail } = build({
      members: [
        { userId: 'u1', email: 'w@acme.test', role: 'admin', digestCadence: 'weekly' },
        { userId: 'u2', email: 'd@acme.test', role: 'admin', digestCadence: 'daily' },
      ],
      weekly: some,
      daily: some,
    });
    const res = await svc.tick(false, monday8);
    expect(res.sent).toBe(2);
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(getDigest.mock.calls.filter(([f]) => f === weeklyFrom)).toHaveLength(1);
    expect(getDigest.mock.calls.filter(([f]) => f === dailyFrom)).toHaveLength(1);
  });

  it('does not send the same recipient twice in one period', async () => {
    const { svc, sendEmail } = build({
      members: [{ userId: 'u1', email: 'w@acme.test', role: 'admin' }],
      weekly: some,
    });
    expect((await svc.tick(false, monday8)).sent).toBe(1);
    const again = await svc.tick(false, monday8);
    expect(again.sent).toBe(0);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('does nothing off the send hour', async () => {
    const { svc, getDigest } = build({
      members: [{ userId: 'u1', email: 'w@acme.test', role: 'admin' }],
      weekly: some,
    });
    const res = await svc.tick(false, monday9);
    expect(res).toEqual({ sent: 0, skipped: 0 });
    expect(getDigest).not.toHaveBeenCalled();
  });

  it('includes a team manager who is only a plain member', async () => {
    const { svc, sendEmail } = build({
      members: [{ userId: 'u1', email: 'm@acme.test', role: 'member', digestCadence: 'daily' }],
      daily: some,
      managers: new Set(['u1']),
    });
    const res = await svc.tick(false, tuesday8);
    expect(res.sent).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });
});
