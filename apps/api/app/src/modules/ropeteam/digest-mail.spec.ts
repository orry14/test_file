import { describe, expect, it } from '@jest/globals';
import { markdownToHtml } from './digest-mail.service.js';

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
