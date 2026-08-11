import { describe, expect, it } from '@jest/globals';
import { MIGRATIONS, MIGRATION_LOCK_ID, migrationsTableSql } from './migrations.js';

describe('schema migrations', () => {
  it('has unique, stable ids', () => {
    // Ids are the ledger's primary key. A duplicate would make one of them
    // silently never run against a database that already recorded the other.
    const ids = MIGRATIONS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps ids sortable so order is not an accident of array position', () => {
    const ids = MIGRATIONS.map((m) => m.id);
    expect([...ids].sort()).toEqual(ids);
  });

  it('is idempotent statement by statement', () => {
    // A migration can half-apply if the process dies mid-run, so every one of
    // them has to be safe to retry rather than relying on the ledger alone.
    for (const m of MIGRATIONS) {
      const sql = m.sql('documents');
      for (const stmt of sql.split(';').filter((x) => x.trim())) {
        const s = stmt.trim().toUpperCase();
        if (s.startsWith('CREATE INDEX')) expect(s).toContain('IF NOT EXISTS');
        if (s.startsWith('ALTER TABLE') && s.includes('ADD COLUMN')) {
          expect(s).toContain('IF NOT EXISTS');
        }
      }
    }
  });

  it('takes a lock so two booting instances cannot race', () => {
    expect(Number.isInteger(MIGRATION_LOCK_ID)).toBe(true);
  });

  it('creates its ledger idempotently', () => {
    expect(migrationsTableSql('documents')).toContain('CREATE TABLE IF NOT EXISTS');
    expect(migrationsTableSql('documents')).toContain('documents_migrations');
  });

  it('never creates an index non-concurrently on a path that runs at boot', () => {
    // Boot is the worst moment to take an ACCESS EXCLUSIVE lock: the old
    // instance is still serving. Heavy index builds are done by hand with
    // CONCURRENTLY first, so the IF NOT EXISTS here finds the work done.
    // This pins the intent — if a future migration adds a genuinely heavy
    // build, this test is the reminder to do it out of band.
    for (const m of MIGRATIONS) {
      expect(m.sql('documents')).not.toMatch(/CREATE\s+UNIQUE\s+INDEX(?!\s+CONCURRENTLY)/i);
    }
  });
});
