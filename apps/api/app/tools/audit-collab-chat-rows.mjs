#!/usr/bin/env node
/**
 * Phase G.2 — who already holds a project-room membership row they should not?
 *
 * G.2 stopped a Collab grant from opening the project chat room. The door is
 * fixed going forward, but a CHAT_THREAD_MEMBER row written BEFORE the fix is
 * data, not logic: any collaborator who opened the room once has one, and the
 * old door honoured it unconditionally. The new door ignores such a row, so
 * nothing has to be deleted for the fix to hold — but you should still know
 * what exists, because those rows are evidence of who read what.
 *
 * READ-ONLY. It deletes nothing and writes nothing. Deleting is a separate,
 * deliberate act: the rows also carry read cursors, and dropping one silently
 * un-reads a room for someone who legitimately belongs to it.
 *
 * Usage:
 *   DATABASE_URL=postgres://user:pass@host:5432/db node tools/audit-collab-chat-rows.mjs
 */
import { execSync } from 'node:child_process';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Set DATABASE_URL to the database you want to audit.');
  process.exit(2);
}

// One statement: every project-room membership row whose holder has a Collab
// grant for that same project. `split_part` pulls the project key back out of
// `channel:project:<orgId>:<projectKey>` — the org id never contains a colon,
// so the key is everything after the second one.
const SQL = `
SELECT
  m.org_id,
  m.doc->>'userId'                      AS member_id,
  substring(m.doc->>'threadKey' from '^channel:project:[^:]*:(.*)$') AS project_key,
  g.doc->>'status'                      AS grant_status,
  m.doc->>'joinedAt'                    AS joined_at
FROM documents m
JOIN documents g
  ON g.type = 'rope_project_access'
 AND g.org_id = m.org_id
 AND g.doc->>'memberId' = m.doc->>'userId'
 AND g.doc->>'projectKey' =
     substring(m.doc->>'threadKey' from '^channel:project:[^:]*:(.*)$')
WHERE m.type = 'chat_thread_member'
  AND m.doc->>'threadKey' LIKE 'channel:project:%'
ORDER BY m.org_id, member_id;
`;

const run = (sql) =>
  execSync(`psql "${url}" -X -A -F '|' --no-align -t -c "${sql.replace(/"/g, '\\"')}"`, {
    encoding: 'utf8',
  }).trim();

let rows;
try {
  rows = run(SQL);
} catch (e) {
  console.error('Query failed — is psql on PATH and the URL reachable?');
  console.error(e.message);
  process.exit(1);
}

const lines = rows ? rows.split('\n').filter(Boolean) : [];
console.log('\nProject-room membership rows held by someone with a Collab grant\n');
if (!lines.length) {
  console.log('  none — no collaborator has ever opened a project room.\n');
  process.exit(0);
}
console.log('  org | member | project | grant | joined');
for (const l of lines) console.log('  ' + l.split('|').join(' | '));
console.log(`\n  ${lines.length} row(s).`);
console.log(
  '\n  These no longer grant access: the door now requires NATIVE project\n' +
    '  membership. Keep them unless you specifically want the read cursors gone.\n',
);
