/**
 * Versioned schema changes, applied once and recorded.
 *
 * WHY THIS EXISTS. `ensureSchema()` re-runs the whole baseline DDL on every
 * boot. That works only because every statement in it is idempotent, and it has
 * no notion of history: nothing records what ran, nothing orders it, and any
 * statement added to that block executes against production the next time a
 * container restarts — with no review gate between "someone edited a template
 * string" and "the live table changed". That is exactly how an index that
 * disabled HOT updates table-wide reached production (see postgres.service.ts).
 *
 * Baseline DDL stays where it is: it is idempotent, it is what creates a fresh
 * database, and rewriting it as migration 0 would buy nothing. Everything that
 * CHANGES an existing table goes here instead, so it runs once, in order, and
 * leaves a row saying so.
 *
 * RULES
 * - Append only. Never edit or renumber an applied migration; a database that
 *   already ran it will not run it again, so an edit silently means two
 *   environments with different schemas.
 * - Keep each one idempotent anyway (IF NOT EXISTS / IF EXISTS). Belt and
 *   braces: a migration that half-applied before a crash must be safe to retry.
 * - Anything that takes a heavy lock (a non-concurrent CREATE INDEX on a large
 *   table, a column rewrite) does NOT belong here — boot is the worst moment to
 *   take an ACCESS EXCLUSIVE lock. Run those by hand with CONCURRENTLY first;
 *   the IF NOT EXISTS here then finds the work already done.
 */
export interface Migration {
  /** Stable, unique, sortable. Never reused, never edited once applied. */
  id: string;
  sql: (table: string) => string;
}

export const MIGRATIONS: Migration[] = [
  {
    // Reporting lines were an unindexed scan per node, and the JSONB fix was
    // unavailable: an index over doc->>'managerId' would put `doc` in the
    // HOT-blocking attribute set and stop every write in the store from being
    // a HOT update. A real column only changes on a re-org, so it stays HOT.
    //
    // Both statements are cheap: ADD COLUMN with no default is metadata-only,
    // and the index is created CONCURRENTLY by hand before deploying, so the
    // IF NOT EXISTS below is a no-op on an already-migrated database.
    id: '001-manager-id-column',
    sql: (table) => `
      ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS manager_id text;
      UPDATE ${table} SET manager_id = doc->>'managerId'
        WHERE type = 'user'
          AND doc->>'managerId' IS NOT NULL
          AND manager_id IS DISTINCT FROM doc->>'managerId';
      CREATE INDEX IF NOT EXISTS ${table}_manager_idx
        ON ${table} (org_id, manager_id) WHERE manager_id IS NOT NULL;
    `,
  },
  {
    // Reserved channels are namespaced per org now (`channel:<orgId>:org`).
    // The old global keys carried NO tenant, so the door could not enforce one
    // — the repository's org filter was the only thing separating customers.
    //
    // These rows are memberships pointing at the old keys. They are dropped
    // rather than rewritten because a membership is not a grant: the directory
    // derives channels from TEAMS at read time, and posting recreates the
    // membership. Verified before writing this: 0 chat_message rows exist, so
    // nothing is orphaned. Delete is also the safe direction — a rewrite that
    // guessed the org wrong would move someone into another tenant's thread.
    id: '002-drop-global-channel-memberships',
    sql: (table) => `
      DELETE FROM ${table}
        WHERE type IN ('chat_thread', 'chat_thread_member')
          AND (doc->>'threadKey' = 'channel:org' OR doc->>'threadKey' = 'channel:managers');
    `,
  },
  {
    // Transcript chunks are read by project for channels and sidebar sorting.
    // Same reasoning as 001: a doc-expression index would kill HOT updates
    // store-wide, so the key is mirrored into a real column (see the upsert).
    // Metadata-only ADD COLUMN; the partial index covers only transcript rows.
    id: '003-project-key-column',
    sql: (table) => `
      ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS project_key text;
      CREATE INDEX IF NOT EXISTS ${table}_project_key_idx
        ON ${table} (org_id, project_key) WHERE project_key IS NOT NULL;
    `,
  },
  {
    // Search over conversations. A sidecar tsvector, same pattern as 001/003:
    // never an expression index over doc. Writers hand text in as a transient
    // `searchText` the upsert strips from the stored doc. Chat rows index
    // their plaintext (the doc already holds it); transcript chunks index
    // per-org KEYED tokens only — a raw tsvector keeps word positions and
    // reads back as the conversation, voiding the ciphertext one column over.
    // The GIN index is partial; on a big live table create it CONCURRENTLY by
    // hand first and this IF NOT EXISTS becomes a no-op. Chat rows backfill
    // from their stored text; transcript rows index forward from ingest. The
    // view re-create is because boot runs the baseline DDL (which replaces
    // the view) BEFORE migrations — without it the new column reaches the
    // view only on the boot after this one.
    id: '004-search-tsv-column',
    sql: (table) => `
      ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS search_tsv tsvector;
      CREATE INDEX IF NOT EXISTS ${table}_search_tsv_idx
        ON ${table} USING gin (search_tsv) WHERE search_tsv IS NOT NULL;
      UPDATE ${table}
         SET search_tsv = to_tsvector('simple', left(doc->>'text', 100000))
       WHERE type = 'chat_message'
         AND doc->>'text' IS NOT NULL
         AND doc->>'deletedAt' IS NULL
         AND search_tsv IS NULL;
      CREATE OR REPLACE VIEW ${table}_live WITH (security_invoker = true) AS
        SELECT * FROM ${table} WHERE expires_at IS NULL OR expires_at > now();
    `,
  },
];

/** DDL for the ledger itself — idempotent, and applied before any migration. */
export const migrationsTableSql = (table: string): string => `
  CREATE TABLE IF NOT EXISTS ${table}_migrations (
    id          text PRIMARY KEY,
    applied_at  timestamptz NOT NULL DEFAULT now()
  );
`;

/**
 * A fixed lock id so concurrent boots serialise instead of racing.
 *
 * Today there is one instance, so nothing races. That is precisely why this is
 * cheap to add now: the moment a second instance exists, two processes would
 * otherwise run the same pending migration simultaneously.
 */
export const MIGRATION_LOCK_ID = 4_812_233_907;
