/**
 * Bulk roster import — CSV parsing + the downloadable template.
 *
 * The import brings a whole team onto the platform in one step (the bulk
 * counterpart to `POST /users/invite`). A company admin downloads the template,
 * fills in their people, and uploads it; each row is invited (created with
 * status `invited`) and optionally elevated to `admin`.
 *
 * CSV is the interchange format because every spreadsheet app (Excel, Numbers,
 * Google Sheets) exports it, and it needs no third-party parser — keeping the
 * server dependency-free. Excel users just "Save As → CSV".
 *
 * What arrives is never the clean file we handed out, so the parser is built for
 * what spreadsheets actually emit: a UTF-8 BOM, semicolons instead of commas
 * (Excel does this in every locale with a comma decimal separator), CR or CRLF
 * line endings, trailing ",,," filler rows, "First name"/"Last name" split
 * across two columns, and hand-typed quotes that don't balance. Every one of
 * those used to either fail loudly for no reason or — worse — quietly drop
 * people. An import that says "success" while losing half the team is the one
 * outcome this file exists to prevent.
 */

/** One parsed roster line. `email` is required; the rest are optional. */
export interface RosterRow {
  email: string;
  name?: string;
  role?: 'admin' | 'member';
  /**
   * Email of this person's manager, when the file names one. Parsed and
   * validated here, but NOT yet applied — reporting lines are still set in the
   * UI (Overview → Unassigned). Carrying the column through means an admin's
   * file isn't silently stripped of information they took the trouble to
   * provide, and the day the service learns to resolve it, the data is already
   * there.
   */
  manager?: string;
  /**
   * 1-based line number in the uploaded file, so error messages point at the
   * exact spreadsheet row the admin sees (counting any title/blank lines above).
   * Absent when rows arrive pre-structured (JSON `rows`), not from a CSV.
   */
  line?: number;
}

/** Outcome of an import — per-row so the admin sees exactly what happened. */
export interface RosterImportResult {
  totalRows: number;
  /** Emails newly added to the roster. */
  created: string[];
  /** Rows whose user already existed (or couldn't be invited) — with the reason. */
  skipped: { email: string; reason: string }[];
  /** Rows that failed structurally or semantically (bad email, bad role…). */
  errors: { row: number; email?: string; reason: string }[];
}

/** Canonical template column order. */
export const ROSTER_TEMPLATE_HEADERS = ['email', 'name', 'role', 'manager'] as const;

/** The two roles a `role` cell may name — quoted verbatim in the error message. */
const ALLOWED_ROLES = ['admin', 'member'] as const;

/**
 * Mirrors `EMAIL_RE` in users.service.ts on purpose: this module stays free of
 * imports so it can be unit-tested (and reused) without dragging in the Nest
 * graph. Deliberately loose — real deliverability is proven by the OTP mail, not
 * by a regex.
 */
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** A column heading we understand, resolved from {@link HEADER_ALIASES}. */
type ColumnField = 'email' | 'name' | 'firstName' | 'lastName' | 'role' | 'manager';

/**
 * Header aliases → canonical field. Lets a customer's existing spreadsheet
 * ("Full Name", "Reports to", …) import without re-labelling — the alternative
 * is an admin hand-editing an HR export, which is where typos come from.
 * Headings are normalized first (see {@link normalizeHeader}), so `First_Name`,
 * `first name` and `FIRST NAME` all land on the same key.
 */
const HEADER_ALIASES: Record<string, ColumnField> = {
  email: 'email',
  'e-mail': 'email',
  'email address': 'email',
  name: 'name',
  'full name': 'name',
  fullname: 'name',
  'display name': 'name',
  displayname: 'name',
  'first name': 'firstName',
  firstname: 'firstName',
  'last name': 'lastName',
  lastname: 'lastName',
  role: 'role',
  manager: 'manager',
  'manager email': 'manager',
  'reports to': 'manager',
};

/**
 * Underscores and doubled spaces are how HR systems (Workday, BambooHR) label
 * their exports; folding them to single spaces means one alias covers
 * `First_Name`, `First  Name` and `first name` alike.
 */
function normalizeHeader(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, ' ');
}

/** The CSV a customer downloads, fills in, and uploads back. */
export function buildRosterTemplateCsv(): string {
  return (
    [
      ROSTER_TEMPLATE_HEADERS.join(','),
      'alice@yourcompany.com,Alice Example,admin,',
      'bob@yourcompany.com,Bob Example,member,alice@yourcompany.com',
    ].join('\r\n') + '\r\n'
  );
}

/** A parsed CSV row plus the 1-based physical line it came from. */
interface CsvRow {
  cells: string[];
  line: number;
  /**
   * Set when the line's quoting is broken. The cells are still returned (best
   * effort) but a caller must treat the row as unusable — see
   * {@link parseCsvLine} for why a broken row is contained to one line.
   */
  error?: string;
}

const UNESCAPED_QUOTE =
  'Malformed quotes — a " appears in the middle of an unquoted value. ' +
  'Either remove it, or wrap the whole value in quotes and double the inner one ("Bo""b").';

const UNTERMINATED_QUOTE =
  'Malformed quotes — a value opens with " but never closes it on this line. ' +
  'Add the closing quote (values may not span multiple lines).';

const TEXT_AFTER_QUOTE =
  'Malformed quotes — text follows a closing " in the same value. ' +
  'A quoted value must end at its closing quote, before the next separator.';

/**
 * Parse ONE physical line into cells. Quoted values (`"Doe, Jane"`) and doubled
 * quotes (`""` → `"`) work as in RFC 4180, with one deliberate departure: a
 * quoted value may not span lines.
 *
 * That departure is the whole point. The RFC-faithful parser this replaced kept
 * a single `inQuotes` flag across the entire file, so one stray `"` typed into
 * an unquoted cell — `Bo"b` — put the parser into quoted mode for the rest of
 * the upload. Every remaining line was appended into that one cell, the rows
 * after it ceased to exist, and because nothing had *failed*, the import
 * reported success: 4 of 35 people created, zero errors, no way for the admin to
 * know. Scoping quotes to a line makes a typo cost exactly one row, and that row
 * is reported, so the count always adds up.
 *
 * Nothing legitimate is lost by it: a roster holds emails, names and roles —
 * none of which contain a newline. A cell that genuinely needs one is a sign the
 * file is not a roster.
 */
function parseCsvLine(line: string, delimiter: string): { cells: string[]; error?: string } {
  const cells: string[] = [];
  let field = '';
  let inQuotes = false;
  /** The value just ended with a closing quote; only padding or a separator may follow. */
  let closed = false;
  /** First problem only — a mangled line produces one actionable message, not ten. */
  let error: string | undefined;

  for (let i = 0; i < line.length; i++) {
    const c = line[i];

    if (inQuotes) {
      if (c !== '"') {
        field += c;
      } else if (line[i + 1] === '"') {
        field += '"'; // escaped quote inside a quoted value
        i++;
      } else {
        inQuotes = false;
        closed = true;
      }
      continue;
    }

    if (c === '"') {
      // A quote only opens a value at the very start of that value (padding in a
      // hand-edited file doesn't count, and is dropped with it). Anywhere else it
      // is a typo, and treating it as literal text keeps the remaining separators
      // on this line meaningful — the row still splits into the right number of
      // cells, it just gets flagged.
      if (field.trim() === '' && !closed) {
        field = '';
        inQuotes = true;
        continue;
      }
      error ??= UNESCAPED_QUOTE;
      field += c;
      closed = false;
      continue;
    }

    if (c === delimiter) {
      cells.push(field);
      field = '';
      closed = false;
      continue;
    }

    if (closed) {
      // `"Doe, Jane" ,x` — padding around a quoted value is common in
      // hand-edited files and harmless, so only real text after the quote counts.
      if (c === ' ' || c === '\t') continue;
      error ??= TEXT_AFTER_QUOTE;
      closed = false;
    }

    field += c;
  }

  if (inQuotes) error ??= UNTERMINATED_QUOTE;
  cells.push(field);
  return { cells, ...(error ? { error } : {}) };
}

/**
 * Split an upload into rows: BOM removed, CRLF/CR/LF all treated as line breaks,
 * every row tagged with the physical line number the admin sees in their
 * spreadsheet. Blank and filler rows are kept here — only the callers know
 * whether an empty line is noise (it always is) or worth counting.
 */
function parseCsvRows(input: string, delimiter: string): CsvRow[] {
  // The BOM is invisible in Excel but would otherwise become part of the first
  // heading, turning "email" into "<BOM>email" — a file that looks perfect on
  // screen and is rejected for having no email column.
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  return text.split('\n').map((line, i) => ({ ...parseCsvLine(line, delimiter), line: i + 1 }));
}

/**
 * A row Excel padded the file with: entirely empty, or nothing but separators
 * (`,,,`). Deleting rows in Excel leaves these behind by the dozen, and an
 * import that reports 40 errors for a 12-person file is an import nobody trusts.
 * A row with broken quotes is never filler, however blank it looks — that one
 * has something to say.
 */
function isFillerRow(row: CsvRow): boolean {
  return !row.error && row.cells.every((c) => c.trim() === '');
}

/**
 * Comma or semicolon, decided once from the header line and applied to the whole
 * file. Excel writes `;` wherever the locale uses a comma as the decimal
 * separator (most of Europe), and those files are otherwise indistinguishable
 * from a broken one-column CSV.
 *
 * The decision is deliberately NOT made per row: a row where the two counts
 * disagree is a row with a comma inside a name, and re-deciding there would
 * shred exactly the rows most likely to matter.
 */
function detectDelimiter(input: string): string {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  // Only lines that could carry a layout at all: a sheet title sitting above the
  // real header has no separator in it and must not get a vote.
  const candidates = text.split('\n').filter((l) => l.includes(',') || l.includes(';'));
  // The header is the line naming the email column — not necessarily line 1,
  // since exports like to prepend a sheet title. Matched loosely (`email`,
  // `E-Mail`, `email_address`) because this runs before any header parsing.
  const header = candidates.find((l) => /e-?mail/i.test(l)) ?? candidates[0] ?? '';
  // Separators inside a quoted value belong to the value, not to the layout.
  const bare = header.replace(/"(?:[^"]|"")*"/g, '');
  const semicolons = (bare.match(/;/g) ?? []).length;
  const commas = (bare.match(/,/g) ?? []).length;
  return semicolons > commas ? ';' : ',';
}

/**
 * Grid form of {@link parseCsvRows} — raw cells only, filler rows dropped, no
 * line numbers and no error channel. Kept for callers that just want the cells;
 * anything importing a roster should use {@link parseRosterCsv} instead, so
 * malformed rows are reported rather than silently handed on.
 */
export function parseCsv(input: string): string[][] {
  const delimiter = detectDelimiter(input);
  return parseCsvRows(input, delimiter)
    .filter((r) => !isFillerRow(r))
    .map((r) => r.cells);
}

/**
 * Parse a roster CSV into structured rows. Reads the header to map columns
 * (alias-aware), requires an `email` column, and pulls each data row into a
 * {@link RosterRow}. Structural problems (broken quotes, missing email cell, bad
 * role value) become `errors`; semantic checks (domain allowlist, duplicates,
 * manager existence) happen later in the service.
 *
 * The contract that matters: every non-filler data row leaves here either as a
 * parsed row or as an error naming its file line. Nothing is dropped in between.
 */
export function parseRosterCsv(text: string): {
  rows: RosterRow[];
  errors: { row: number; email?: string; reason: string }[];
} {
  const delimiter = detectDelimiter(text);
  const grid = parseCsvRows(text, delimiter).filter((r) => !isFillerRow(r));
  const errors: { row: number; email?: string; reason: string }[] = [];
  if (grid.length === 0) return { rows: [], errors: [{ row: 0, reason: 'File is empty' }] };

  // Locate the header — the first row carrying a recognized `email` column.
  // Spreadsheet exports (Numbers, Excel) often prepend a sheet title or a blank
  // line above the real header, so we skip anything before it rather than
  // treating that junk as the header and rejecting the whole file.
  const headerIdx = grid.findIndex((r) =>
    r.cells.some((h) => HEADER_ALIASES[normalizeHeader(h)] === 'email'),
  );
  if (headerIdx === -1) {
    return {
      rows: [],
      errors: [
        {
          row: 1,
          reason:
            'Missing required "email" column — the file needs a header row with an "email" column',
        },
      ],
    };
  }

  const colToField = grid[headerIdx].cells.map((h) => HEADER_ALIASES[normalizeHeader(h)]);
  const emailCol = colToField.indexOf('email');

  const rows: RosterRow[] = [];
  for (let r = headerIdx + 1; r < grid.length; r++) {
    const { cells, line, error } = grid[r];

    // Broken quoting makes every cell on the line suspect — the values after the
    // stray quote may have been split in the wrong places. Report it against the
    // line the admin can see and fix, and don't invite anybody from it.
    if (error) {
      const email = emailCol >= 0 ? (cells[emailCol] ?? '').trim().toLowerCase() : '';
      errors.push({ row: line, ...(email ? { email } : {}), reason: error });
      continue;
    }

    const rec: Partial<RosterRow> = { line };
    let firstName = '';
    let lastName = '';

    // Read the email up front so a complaint about any other column can name the
    // person it concerns, whatever order the customer's columns happen to be in.
    const upfront = emailCol >= 0 ? (cells[emailCol] ?? '').trim().toLowerCase() : '';
    if (upfront) rec.email = upfront;

    for (let c = 0; c < cells.length; c++) {
      const field = colToField[c];
      if (!field) continue; // a column we don't recognize — carried by the file, not by us
      const value = cells[c].trim();
      if (!value) continue;

      if (field === 'role') {
        const role = value.toLowerCase();
        if (role !== 'admin' && role !== 'member') {
          // The overwhelmingly common mistake is an HR export whose "role" column
          // holds the person's job title. Saying only "invalid role" leaves the
          // admin re-reading the template; naming the confusion fixes the file.
          errors.push({
            row: line,
            email: rec.email,
            reason:
              `Invalid role "${value}" — allowed values are ${ALLOWED_ROLES.map((x) => `"${x}"`).join(' or ')}. ` +
              `This column is the app permission level, not the person's job title; ` +
              `leave it blank for a regular team member.`,
          });
          continue;
        }
        rec.role = role;
      } else if (field === 'email') {
        // Lowercased at the door: the roster is keyed by email everywhere
        // downstream, and "A.Person@" vs "a.person@" would import as two people.
        rec.email = value.toLowerCase();
      } else if (field === 'manager') {
        const manager = value.toLowerCase();
        if (!EMAIL_RE.test(manager)) {
          // Checked here rather than in the service because the service does not
          // read `manager` yet — this is currently the only place that can catch
          // a manager's name being typed where their address belongs.
          errors.push({
            row: line,
            email: rec.email,
            reason: `Invalid manager "${value}" — the manager column takes the manager's email address`,
          });
          continue;
        }
        rec.manager = manager;
      } else if (field === 'name') {
        rec.name = value;
      } else if (field === 'firstName') {
        firstName = value;
      } else if (field === 'lastName') {
        lastName = value;
      }
    }

    // HR exports split the name in two far more often than they don't. A single
    // `name` column always wins where the file has both, so a customer who
    // deliberately fills in a display name gets the name they chose.
    if (!rec.name) {
      const combined = [firstName, lastName].filter(Boolean).join(' ');
      if (combined) rec.name = combined;
    }

    if (!rec.email) {
      errors.push({ row: line, reason: 'Row has no email — skipped' });
      continue;
    }
    rows.push(rec as RosterRow);
  }
  return { rows, errors };
}
