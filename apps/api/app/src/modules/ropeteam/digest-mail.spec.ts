import { describe, expect, it, jest } from '@jest/globals';
import { DigestMailService, markdownToHtml } from './digest-mail.service.js';
import { previousDigestWindowFrom } from './digest-window.js';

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
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Acme — last week' }));
  });
});
