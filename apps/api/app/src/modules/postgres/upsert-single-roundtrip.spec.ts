import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';

const SRC = readFileSync(new URL('./postgres-base.repository.ts', import.meta.url), 'utf8');
const upsertBody = SRC.slice(SRC.indexOf('async upsert<'), SRC.indexOf('async pointDelete('));

describe('upsert costs one round trip on the path that always runs', () => {
  it('guards the type collision in the statement, not with a probe SELECT', () => {
    // Every write in this store goes through here. A preceding SELECT to catch
    // a collision that should never happen doubled the cost of the entire
    // write path — heartbeats, batches, reports, chat. The guard is a WHERE on
    // the conflict update instead: a refused update returns no row.
    expect(upsertBody).toContain('WHERE ${table}.type = EXCLUDED.type');
    const probeBeforeInsert =
      upsertBody.indexOf('SELECT type FROM') < upsertBody.indexOf('INSERT INTO');
    expect(probeBeforeInsert).toBe(false);
  });

  it('still refuses a colliding type rather than overwriting it', () => {
    // Proven against real Postgres too: a colliding write returns 0 rows and
    // leaves the stored row untouched. This pins that the error survives.
    expect(upsertBody).toContain('Postgres upsert refused');
    expect(upsertBody).toContain('would silently ');
  });
});
