import { beforeEach, describe, expect, it } from '@jest/globals';
import { runInOrg } from '../../common/context/org-context.js';
import type { AppConfigService } from '../config/config.service.js';
import { InvitesRepository } from '../orgs/invites.repository.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { buildRosterTemplateCsv, parseRosterCsv } from './roster-import.js';
import { UsersRepository } from './users.repository.js';
import { UsersService } from './users.service.js';

describe('parseRosterCsv', () => {
  it('maps aliased headers and trims values', () => {
    const csv = 'Email,Full Name,Role\n a@x.com , Alice , admin \n';
    const { rows, errors } = parseRosterCsv(csv);
    expect(errors).toEqual([]);
    expect(rows).toEqual([{ email: 'a@x.com', name: 'Alice', role: 'admin', line: 2 }]);
  });

  it('handles quoted fields with embedded commas', () => {
    const csv = 'email,name\n"a@x.com","Doe, Jane"\n';
    const { rows } = parseRosterCsv(csv);
    expect(rows[0]).toEqual({ email: 'a@x.com', name: 'Doe, Jane', line: 2 });
  });

  it('flags an invalid role but keeps the row', () => {
    const csv = 'email,role\na@x.com,superuser\n';
    const { rows, errors } = parseRosterCsv(csv);
    expect(rows).toEqual([{ email: 'a@x.com', line: 2 }]);
    expect(errors[0].reason).toMatch(/Invalid role/);
  });

  it('names the allowed roles and calls out a pasted job title', () => {
    const csv = 'email,role\na@x.com,Senior Engineering Manager\n';
    const { rows, errors } = parseRosterCsv(csv);
    expect(rows).toEqual([{ email: 'a@x.com', line: 2 }]);
    // The message has to do three things: quote what they typed, name the two
    // legal values, and say out loud that this column is not the job title.
    expect(errors).toHaveLength(1);
    expect(errors[0].row).toBe(2);
    expect(errors[0].email).toBe('a@x.com');
    expect(errors[0].reason).toContain('Senior Engineering Manager');
    expect(errors[0].reason).toMatch(/"admin"/);
    expect(errors[0].reason).toMatch(/"member"/);
    expect(errors[0].reason).toMatch(/job title/i);
  });

  it('skips a leading title / blank line before the header (Numbers/Excel export)', () => {
    const csv = 'roster-template\n\nemail,name\na@x.com,Alice\n';
    const { rows, errors } = parseRosterCsv(csv);
    expect(errors).toEqual([]);
    // Title on line 1, blank on 2, header on 3 → data begins on line 4.
    expect(rows).toEqual([{ email: 'a@x.com', name: 'Alice', line: 4 }]);
  });

  it('reports the error row as the real file line (title + header counted)', () => {
    const csv = 'roster-template\n\nemail,name\ngood@x.com,Good\nbad-email,Bad\n';
    const { rows, errors } = parseRosterCsv(csv);
    expect(rows.map((r) => r.line)).toEqual([4, 5]); // good line 4, bad line 5
    // (bad-email is structurally fine here; the service flags it — see below.)
    expect(errors).toEqual([]);
  });

  it('errors when the email column is missing', () => {
    const { rows, errors } = parseRosterCsv('name,role\nAlice,admin\n');
    expect(rows).toEqual([]);
    expect(errors[0].reason).toMatch(/Missing required "email"/);
  });

  it('skips blank lines and rows with no email, reporting the real line', () => {
    const csv = 'email,name\n\na@x.com,Alice\n,NoEmail\n';
    const { rows, errors } = parseRosterCsv(csv);
    expect(rows).toEqual([{ email: 'a@x.com', name: 'Alice', line: 3 }]);
    expect(errors.find((e) => /no email/.test(e.reason))?.row).toBe(4);
  });

  it('lowercases emails so casing never imports the same person twice', () => {
    const { rows } = parseRosterCsv('email\nA.Person@X.COM\n');
    expect(rows).toEqual([{ email: 'a.person@x.com', line: 2 }]);
  });

  /**
   * The regression that this module exists for. A single stray quote in an
   * UNQUOTED cell used to flip the parser into quoted mode for the rest of the
   * file: everything after it was swallowed into that one cell, the remaining
   * people vanished, and the import reported success with zero errors.
   */
  describe('stray double-quote (the silent data-loss bug)', () => {
    const csv =
      'email,name,role\n' +
      'a@x.com,Alice,member\n' +
      'b@x.com,Bo"b,member\n' + // ← the typo
      'c@x.com,Carol,member\n' +
      'd@x.com,Dave,member\n';

    it('keeps parsing every later row instead of swallowing the file', () => {
      const { rows } = parseRosterCsv(csv);
      expect(rows.map((r) => r.email)).toEqual(['a@x.com', 'c@x.com', 'd@x.com']);
      expect(rows.map((r) => r.line)).toEqual([2, 4, 5]);
      // Carol and Dave arrive as themselves. They used to arrive as the tail of
      // Bob's name cell: "Bob,member\nc@x.com,Carol,member\nd@x.com,Dave,member".
      expect(rows.map((r) => r.name)).toEqual(['Alice', 'Carol', 'Dave']);
      expect(rows.every((r) => !(r.name ?? '').includes('\n'))).toBe(true);
    });

    it('reports the bad row loudly, on its own file line', () => {
      const { errors } = parseRosterCsv(csv);
      expect(errors).toHaveLength(1);
      expect(errors[0].row).toBe(3);
      expect(errors[0].email).toBe('b@x.com');
      expect(errors[0].reason).toMatch(/quote/i);
    });

    it('accounts for every data row — nothing is silently lost', () => {
      const { rows, errors } = parseRosterCsv(csv);
      expect(rows.length + errors.length).toBe(4); // 4 data lines in, 4 out
    });

    it('contains an unterminated quote to its own line', () => {
      // `"Bob` never closes: the old parser ate the rest of the upload.
      const { rows, errors } = parseRosterCsv(
        'email,name\na@x.com,Alice\nb@x.com,"Bob\nc@x.com,Carol\n',
      );
      expect(rows.map((r) => r.email)).toEqual(['a@x.com', 'c@x.com']);
      expect(errors).toHaveLength(1);
      expect(errors[0].row).toBe(3);
      expect(errors[0].reason).toMatch(/never closes it on this line/);
    });

    it('flags text after a closing quote but tolerates padding around one', () => {
      const bad = parseRosterCsv('email,name\na@x.com,"Doe, Jane" Smith\n');
      expect(bad.rows).toEqual([]);
      expect(bad.errors[0].reason).toMatch(/closing/);

      const padded = parseRosterCsv('email,name\na@x.com, "Doe, Jane" \n');
      expect(padded.errors).toEqual([]);
      expect(padded.rows).toEqual([{ email: 'a@x.com', name: 'Doe, Jane', line: 2 }]);
    });

    it('still unescapes a properly doubled quote', () => {
      const { rows, errors } = parseRosterCsv('email,name\na@x.com,"Bo""b"\n');
      expect(errors).toEqual([]);
      expect(rows).toEqual([{ email: 'a@x.com', name: 'Bo"b', line: 2 }]);
    });
  });

  describe('real-world spreadsheet exports', () => {
    it('reads a semicolon-delimited file (Excel in a comma-decimal locale)', () => {
      const csv = 'email;name;role\na@x.com;Alice;admin\nb@x.com;Bob;member\n';
      const { rows, errors } = parseRosterCsv(csv);
      expect(errors).toEqual([]);
      expect(rows).toEqual([
        { email: 'a@x.com', name: 'Alice', role: 'admin', line: 2 },
        { email: 'b@x.com', name: 'Bob', role: 'member', line: 3 },
      ]);
    });

    it('picks the delimiter from the header and keeps commas inside values', () => {
      // Semicolon file whose name column contains a comma — the comma is data.
      const { rows, errors } = parseRosterCsv('email;name\na@x.com;Doe, Jane\n');
      expect(errors).toEqual([]);
      expect(rows).toEqual([{ email: 'a@x.com', name: 'Doe, Jane', line: 2 }]);
    });

    it('strips a UTF-8 BOM so the first heading is still "email"', () => {
      const { rows, errors } = parseRosterCsv('\uFEFFemail,name\na@x.com,Alice\n');
      expect(errors).toEqual([]);
      expect(rows).toEqual([{ email: 'a@x.com', name: 'Alice', line: 2 }]);
    });

    it('accepts CRLF (Windows Excel) and CR (classic Mac) line endings', () => {
      const crlf = parseRosterCsv('email,name\r\na@x.com,Alice\r\nb@x.com,Bob\r\n');
      expect(crlf.errors).toEqual([]);
      expect(crlf.rows).toEqual([
        { email: 'a@x.com', name: 'Alice', line: 2 },
        { email: 'b@x.com', name: 'Bob', line: 3 },
      ]);

      const cr = parseRosterCsv('email,name\ra@x.com,Alice\r');
      expect(cr.errors).toEqual([]);
      expect(cr.rows).toEqual([{ email: 'a@x.com', name: 'Alice', line: 2 }]);
    });

    it('ignores empty and delimiter-only filler rows without reporting them', () => {
      // Excel leaves ",,," rows behind wherever content was deleted.
      const csv =
        'email,name,role\na@x.com,Alice,member\n,,\n , , \n\n,,\nb@x.com,Bob,member\n,,\n';
      const { rows, errors } = parseRosterCsv(csv);
      expect(errors).toEqual([]);
      expect(rows).toEqual([
        { email: 'a@x.com', name: 'Alice', role: 'member', line: 2 },
        { email: 'b@x.com', name: 'Bob', role: 'member', line: 7 },
      ]);
    });

    it('ignores semicolon-only filler rows too', () => {
      const { rows, errors } = parseRosterCsv('email;name\na@x.com;Alice\n;;\n');
      expect(errors).toEqual([]);
      expect(rows).toEqual([{ email: 'a@x.com', name: 'Alice', line: 2 }]);
    });

    it('combines First name + Last name when there is no name column', () => {
      const csv = 'Email,First Name,Last Name,Role\na@x.com,Alice,Anderson,admin\n';
      const { rows, errors } = parseRosterCsv(csv);
      expect(errors).toEqual([]);
      expect(rows).toEqual([{ email: 'a@x.com', name: 'Alice Anderson', role: 'admin', line: 2 }]);
    });

    it('handles underscored HR-export headings and a half-filled name', () => {
      const csv = 'email_address,First_Name,last_name\na@x.com,Alice,\nb@x.com,,Bobson\n';
      const { rows, errors } = parseRosterCsv(csv);
      expect(errors).toEqual([]);
      expect(rows).toEqual([
        { email: 'a@x.com', name: 'Alice', line: 2 },
        { email: 'b@x.com', name: 'Bobson', line: 3 },
      ]);
    });

    it('prefers an explicit name column over first + last', () => {
      const csv = 'email,name,first name,last name\na@x.com,Ali,Alice,Anderson\n';
      const { rows } = parseRosterCsv(csv);
      expect(rows).toEqual([{ email: 'a@x.com', name: 'Ali', line: 2 }]);
    });
  });

  describe('manager column', () => {
    it('parses "manager", "manager email" and "reports to"', () => {
      for (const heading of ['manager', 'Manager Email', 'Reports To']) {
        const { rows, errors } = parseRosterCsv(`email,${heading}\na@x.com,Boss@X.com\n`);
        expect(errors).toEqual([]);
        expect(rows).toEqual([{ email: 'a@x.com', manager: 'boss@x.com', line: 2 }]);
      }
    });

    it('rejects a manager cell that is a name rather than an email', () => {
      const { rows, errors } = parseRosterCsv('email,manager\na@x.com,Rajeesh\n');
      // The row still imports — only the unusable manager value is dropped.
      expect(rows).toEqual([{ email: 'a@x.com', line: 2 }]);
      expect(errors).toHaveLength(1);
      expect(errors[0].row).toBe(2);
      expect(errors[0].email).toBe('a@x.com');
      expect(errors[0].reason).toMatch(/manager.*email address/i);
    });

    it('leaves manager unset when the cell is blank', () => {
      const { rows, errors } = parseRosterCsv('email,name,manager\na@x.com,Alice,\n');
      expect(errors).toEqual([]);
      expect(rows).toEqual([{ email: 'a@x.com', name: 'Alice', line: 2 }]);
    });
  });

  it('round-trips the template it hands out', () => {
    // Whatever we generate must survive our own parser — the template is the
    // one file every customer starts from.
    const { rows, errors } = parseRosterCsv(buildRosterTemplateCsv());
    expect(errors).toEqual([]);
    expect(rows).toEqual([
      { email: 'alice@yourcompany.com', name: 'Alice Example', role: 'admin', line: 2 },
      {
        email: 'bob@yourcompany.com',
        name: 'Bob Example',
        role: 'member',
        manager: 'alice@yourcompany.com',
        line: 3,
      },
    ]);
  });
});

describe('UsersService.importRoster', () => {
  let repo: UsersRepository;
  let memberships: MembershipsRepository;
  let service: UsersService;

  const cfg = {
    isEmailDomainAllowed: (email: string | undefined | null) => /@napster\.com$/i.test(email ?? ''),
    isAdminEmail: () => false,
  } as unknown as AppConfigService;

  /**
   * The import is org-scoped: a row lands somebody on the CURRENT org's
   * roster, so every call runs inside the same scope the OrgScopeInterceptor
   * would establish for an org-token request.
   */
  const ORG = 'org-import-test';
  const inOrg = <T>(fn: () => Promise<T>) =>
    runInOrg({ orgId: ORG, userId: 'actor', role: 'admin' }, fn);

  beforeEach(() => {
    repo = new UsersRepository();
    memberships = new MembershipsRepository();
    service = new UsersService(repo, cfg, memberships);
  });

  it('creates users, memberships in the current org, and per-org admin roles from the role column', async () => {
    const res = await inOrg(() =>
      service.importRoster('actor', [
        { email: 'lead@napster.com', name: 'Lead', role: 'admin' },
        { email: 'member@napster.com', name: 'Member', role: 'member' },
      ]),
    );
    expect(res.created).toEqual(['lead@napster.com', 'member@napster.com']);
    expect(res.errors).toEqual([]);

    const lead = await repo.findByEmail('lead@napster.com');
    expect(lead).not.toBeNull();
    // The row's role lands on the MEMBERSHIP — the per-org role is what
    // authorization reads now, not the legacy global field.
    const rows = await inOrg(() => memberships.listForOrg(ORG));
    const byEmail = new Map(rows.map((m) => [m.email, m]));
    expect(byEmail.get('lead@napster.com')?.role).toBe('admin');
    expect(byEmail.get('member@napster.com')?.role).toBe('member');
    expect(byEmail.get('lead@napster.com')?.status).toBe('invited');
  });

  it('skips someone already on THIS org roster, but enrolls an existing global user as a new member', async () => {
    // dup exists globally AND in this org — a true duplicate.
    await service.inviteUser('dup@napster.com');
    await inOrg(() => service.importRoster('actor', [{ email: 'dup@napster.com' }]));
    const res = await inOrg(() => service.importRoster('actor', [{ email: 'dup@napster.com' }]));
    expect(res.created).toEqual([]);
    expect(res.skipped[0].email).toBe('dup@napster.com');
    expect(res.skipped[0].reason).toMatch(/member of this organization/i);

    // other exists globally (another org's person) but NOT here — importing
    // them must succeed: under multi-tenancy that is enrollment, not a dupe.
    await service.inviteUser('other@napster.com');
    const res2 = await inOrg(() => service.importRoster('actor', [{ email: 'other@napster.com' }]));
    expect(res2.created).toEqual(['other@napster.com']);
  });

  it('reports invalid emails and disallowed domains as errors', async () => {
    const res = await inOrg(() =>
      service.importRoster('actor', [{ email: 'not-an-email' }, { email: 'outsider@gmail.com' }]),
    );
    expect(res.created).toEqual([]);
    expect(res.errors).toHaveLength(2);
    expect(res.errors[0].reason).toMatch(/Invalid email/);
    expect(res.errors[1].reason).toMatch(/allowlist/);
  });

  it('reports errors against the file line the row carries', async () => {
    const res = await inOrg(() =>
      service.importRoster('actor', [
        { email: 'good@napster.com', line: 4 },
        { email: 'bad-email', line: 5 },
      ]),
    );
    expect(res.created).toEqual(['good@napster.com']);
    expect(res.errors).toEqual([{ row: 5, email: 'bad-email', reason: 'Invalid email address' }]);
  });

  it('wires the manager column into reporting lines, and reports a missing manager per-row', async () => {
    const res = await inOrg(() =>
      service.importRoster('actor', [
        { email: 'boss@napster.com', name: 'Boss', line: 2 },
        { email: 'dev@napster.com', name: 'Dev', manager: 'boss@napster.com', line: 3 },
        { email: 'lost@napster.com', name: 'Lost', manager: 'ghost@napster.com', line: 4 },
      ]),
    );
    expect(res.created).toEqual(['boss@napster.com', 'dev@napster.com', 'lost@napster.com']);

    const boss = await repo.findByEmail('boss@napster.com');
    const dev = await repo.findByEmail('dev@napster.com');
    expect(dev?.managerId).toBe(boss?.id);

    // The unknown manager is a per-row error, not an abort — lost still landed.
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toMatchObject({ row: 4, email: 'lost@napster.com' });
    expect(res.errors[0].reason).toMatch(/ghost@napster\.com/);
  });

  it('refuses to run without an org scope — the fail-closed guarantee', async () => {
    await expect(service.importRoster('actor', [{ email: 'a@napster.com' }])).rejects.toThrow(
      /org-scoped/,
    );
  });

  it('imports every good row of a file whose middle row has a stray quote', async () => {
    // End to end on the bug: parse errors and import results together must
    // account for all 4 people, and 3 of them must actually land.
    const csv =
      'email,name\n' +
      'a@napster.com,Alice\n' +
      'b@napster.com,Bo"b\n' +
      'c@napster.com,Carol\n' +
      'd@napster.com,Dave\n';
    const parsed = parseRosterCsv(csv);
    const res = await inOrg(() => service.importRoster('actor', parsed.rows));
    expect(res.created).toEqual(['a@napster.com', 'c@napster.com', 'd@napster.com']);
    expect(parsed.errors).toHaveLength(1);
    expect(res.created.length + res.skipped.length + res.errors.length + parsed.errors.length).toBe(
      4,
    );
  });
});

describe('UsersService — seat limits on the roster doors', () => {
  let repo: UsersRepository;
  let memberships: MembershipsRepository;
  let invites: InvitesRepository;
  let orgs: OrgsRepository;
  let service: UsersService;

  const cfg = {
    isEmailDomainAllowed: (email: string | undefined | null) => /@napster\.com$/i.test(email ?? ''),
    isAdminEmail: () => false,
  } as unknown as AppConfigService;

  const ORG = '33333333-3333-4333-8333-333333333333';
  const inOrg = <T>(fn: () => Promise<T>) =>
    runInOrg({ orgId: ORG, userId: 'actor', role: 'admin' }, fn);

  const seed = async (seatLimit: number) => {
    await orgs.create({
      id: ORG,
      slug: 'napster',
      name: 'Napster',
      autoJoinDomains: [],
      timezone: 'Asia/Kolkata',
      plan: 'standard',
      seatLimit,
      createdBy: 'founder',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  };

  beforeEach(() => {
    repo = new UsersRepository();
    memberships = new MembershipsRepository();
    invites = new InvitesRepository();
    orgs = new OrgsRepository();
    service = new UsersService(repo, cfg, memberships, invites, orgs);
  });

  it('adds a single person to the org roster, not just the global user table', async () => {
    // The bug this pins: POST /users/invite used to create only the global USER
    // row, so the person never appeared on any org's roster.
    await seed(10);
    await inOrg(() => service.addToRoster('one@napster.com'));
    const roster = await inOrg(() => memberships.listForOrg(ORG));
    expect(roster.map((m) => m.email)).toEqual(['one@napster.com']);
    expect(roster[0].status).toBe('invited');
  });

  it('refuses a single add when the org is full', async () => {
    await seed(1);
    await inOrg(() => service.addToRoster('one@napster.com'));
    await expect(inOrg(() => service.addToRoster('two@napster.com'))).rejects.toThrow(
      /1 seat\(s\)/,
    );
  });

  it('imports everyone who fits and reports the overflow per row', async () => {
    // Not an abort: rejecting all 3 because the last one overflows would lose
    // the 2 that fit, and the admin has no way to tell which row to remove.
    await seed(2);
    const res = await inOrg(() =>
      service.importRoster('actor', [
        { email: 'a@napster.com' },
        { email: 'b@napster.com' },
        { email: 'c@napster.com' },
      ]),
    );
    expect(res.created).toEqual(['a@napster.com', 'b@napster.com']);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toMatchObject({ email: 'c@napster.com' });
    expect(res.errors[0].reason).toMatch(/No seats left/);
  });

  it('does not charge a seat for someone already on the roster', async () => {
    await seed(2);
    await inOrg(() => service.addToRoster('a@napster.com'));
    const res = await inOrg(() =>
      service.importRoster('actor', [{ email: 'a@napster.com' }, { email: 'b@napster.com' }]),
    );
    expect(res.skipped).toHaveLength(1);
    expect(res.created).toEqual(['b@napster.com']);
    expect(res.errors).toEqual([]);
  });

  it('counts an outstanding invitation against the roster doors too', async () => {
    await seed(1);
    await inOrg(() =>
      invites.create({
        id: 'inv-1',
        orgId: ORG,
        email: 'pending@napster.com',
        role: 'member',
        tokenHash: 'x',
        invitedBy: 'actor',
        createdAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
    );
    await expect(inOrg(() => service.addToRoster('one@napster.com'))).rejects.toThrow(
      /1 invitation\(s\) outstanding/,
    );
  });
});
