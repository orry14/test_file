// Provision the PostgreSQL schema for team-management-api.
//
// Creates the `documents` (and, with DATA_MODE=demo, `documents_demo`) table,
// its indexes, and the TTL-filtering `<table>_live` view. Idempotent — every
// statement is IF NOT EXISTS / CREATE OR REPLACE, so re-running is safe.
//
// The API also creates this schema on boot (PostgresService.ensureSchema), so
// this tool is only needed when the DB user the API runs as lacks DDL rights
// and a privileged user must pre-create the schema.
//
// Usage:
//   DATABASE_URL=postgres://user:pass@host:5432/db node tools/setup-postgres.mjs
//   DATA_MODE=demo DATABASE_URL=... node tools/setup-postgres.mjs   # creates documents_demo
//
// This is a plain .mjs script that can't import the compiled TS cleanly, so it
// re-implements the tiny table-name + DDL rules inline. Keep in sync with
// src/config/data-mode.ts (resolveDataTable) and
// src/modules/postgres/postgres.service.ts (buildSchemaSql).

import pg from 'pg';

const REAL_TABLE = (process.env.DATABASE_TABLE ?? 'documents').trim();
const isDemo = (process.env.DATA_MODE ?? '').trim().toLowerCase() === 'demo';
const TABLE = isDemo ? process.env.DEMO_DATA_TABLE?.trim() || `${REAL_TABLE}_demo` : REAL_TABLE;
const VIEW = `${TABLE}_live`;

if (!/^[a-z_][a-z0-9_]*$/.test(TABLE)) {
  console.error(`Unsafe table identifier: "${TABLE}"`);
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required, e.g. postgres://user:pass@host:5432/db');
  process.exit(1);
}

const schemaSql = `
  CREATE TABLE IF NOT EXISTS ${TABLE} (
    pk         text        NOT NULL,
    id         text        NOT NULL,
    type       text        NOT NULL,
    doc        jsonb       NOT NULL,
    version    integer     NOT NULL DEFAULT 1,
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (pk, id)
  );
  CREATE INDEX IF NOT EXISTS ${TABLE}_type_idx ON ${TABLE} (type);
  CREATE INDEX IF NOT EXISTS ${TABLE}_type_pk_idx ON ${TABLE} (type, pk);
  CREATE INDEX IF NOT EXISTS ${TABLE}_expires_idx ON ${TABLE} (expires_at) WHERE expires_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS ${TABLE}_doc_gin_idx ON ${TABLE} USING gin (doc jsonb_path_ops);
  CREATE OR REPLACE VIEW ${VIEW} AS
    SELECT * FROM ${TABLE} WHERE expires_at IS NULL OR expires_at > now();
`;

const ssl =
  (process.env.PG_SSL ?? '').toLowerCase() === 'true' || /sslmode=require/.test(url)
    ? { rejectUnauthorized: false }
    : undefined;

const client = new pg.Client({ connectionString: url, ssl });

try {
  await client.connect();
  await client.query(schemaSql);
  console.log(
    `✓ Postgres schema ready: table "${TABLE}", view "${VIEW}"${isDemo ? ' (demo)' : ''}`,
  );
} catch (err) {
  console.error(`✗ Failed to provision schema: ${err.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
