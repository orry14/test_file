import { describe, expect, it } from '@jest/globals';
import { runInOrg } from '../../common/context/org-context.js';
import { DEFAULT_PAGE_SIZE, PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import type { PostgresService } from '../postgres/postgres.service.js';
import { PostgresRopeteamRepository } from './ropeteam.repository.postgres.js';

/**
 * The silent-truncation class of bug, pinned at the layer that causes it.
 *
 * queryDocs applies DEFAULT_PAGE_SIZE whether or not a caller passes a limit.
 * A reader that means "all of X" and calls it directly therefore returns the
 * first 1000 rows and NO signal that more exist — every consumer then computes
 * a confident answer over a partial set. Nothing errors; the data is just
 * wrong, which is the worst failure shape available.
 *
 * These exercise the REAL base repository against a faked SQL layer, so the
 * paging under test is the shipped code rather than a reimplementation.
 */
function pgWith(rowCount: number): { pg: PostgresService; queries: () => number } {
  const rows = Array.from({ length: rowCount }, (_, i) => ({
    doc: { id: `snapshot:m${String(i).padStart(5, '0')}`, sessions: [] },
  }));
  let queries = 0;
  const pg = {
    liveView: () => 'documents_live',
    table: () => 'documents',
    query: async (sql: string) => {
      queries += 1;
      const offset = Number(/OFFSET (\d+)/.exec(sql)?.[1] ?? 0);
      const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? DEFAULT_PAGE_SIZE);
      return { rows: rows.slice(offset, offset + limit) };
    },
  } as unknown as PostgresService;
  return { pg, queries: () => queries };
}

const inOrg = <T>(fn: () => Promise<T>) =>
  runInOrg({ orgId: 'org-1', userId: 'u1', role: 'member' }, fn);

describe('whole-type reads page to completion', () => {
  it('an org larger than one page returns every snapshot, not the first 1000', async () => {
    const { pg, queries } = pgWith(2500);
    const repo = new PostgresRopeteamRepository(new PostgresBaseRepository(pg));
    const all = await inOrg(() => repo.listAllSnapshots());

    expect(all).toHaveLength(2500); // silently 1000 before the fix
    expect(queries()).toBeGreaterThan(1);
    expect(new Set(all.map((s) => s.id)).size).toBe(2500);
    expect(all[0].id).toBe('m00000');
    expect(all[all.length - 1].id).toBe('m02499');
  });

  it('an org of exactly one page reads in full without looping forever', async () => {
    const { pg, queries } = pgWith(DEFAULT_PAGE_SIZE);
    const repo = new PostgresRopeteamRepository(new PostgresBaseRepository(pg));
    expect(await inOrg(() => repo.listAllSnapshots())).toHaveLength(DEFAULT_PAGE_SIZE);
    // A full page must be followed by one more read to learn that it ended.
    expect(queries()).toBe(2);
  });

  it('a small org costs exactly one query', async () => {
    const { pg, queries } = pgWith(12);
    const repo = new PostgresRopeteamRepository(new PostgresBaseRepository(pg));
    expect(await inOrg(() => repo.listAllSnapshots())).toHaveLength(12);
    expect(queries()).toBe(1);
  });

  it('paging uses a stable order — without one, pages overlap or drop rows', async () => {
    let sawOrderBy = false;
    const pg = {
      liveView: () => 'documents_live',
      table: () => 'documents',
      query: async (sql: string) => {
        if (/ORDER BY/.test(sql)) sawOrderBy = true;
        return { rows: [] };
      },
    } as unknown as PostgresService;
    await inOrg(() => new PostgresBaseRepository(pg).queryAllDocs('type = $1', ['x']));
    expect(sawOrderBy).toBe(true);
  });

  it('the roster-scoped read is point reads, so org size never bounds it', async () => {
    const seen: string[] = [];
    const base = {
      pointRead: async (_t: string, id: string) => {
        seen.push(id);
        return { id, sessions: [] };
      },
    } as unknown as PostgresBaseRepository;
    const repo = new PostgresRopeteamRepository(base);
    const got = await repo.listSnapshotsForMembers(Array.from({ length: 1500 }, (_, i) => `m${i}`));
    expect(got).toHaveLength(1500);
    expect(seen).toHaveLength(1500);
  });

  it('the roster read de-duplicates rather than re-querying', async () => {
    let reads = 0;
    const base = {
      pointRead: async (_t: string, id: string) => {
        reads += 1;
        return { id, sessions: [] };
      },
    } as unknown as PostgresBaseRepository;
    await new PostgresRopeteamRepository(base).listSnapshotsForMembers(['a', 'a', 'b', 'b', 'b']);
    expect(reads).toBe(2);
  });
});
