/**
 * Demo-vs-real dataset selection.
 *
 * A single env var, `DATA_MODE`, decides which documents table the app reads
 * and writes. It deliberately does NOT change `TCENV` (which set of *config* to
 * load) — it only swaps the *data* table inside whatever config is already
 * active:
 *
 *   DATA_MODE unset | "real"  →  real data   (database.tableName, e.g. "documents")
 *   DATA_MODE="demo"          →  dummy data  (the demo table, e.g. "documents_demo")
 *
 * Real is the default on purpose: an unconfigured run can never accidentally
 * touch the demo table, and — more importantly — someone who forgets the flag
 * lands on real data rather than silently demoing an empty dataset.
 *
 * Same database, same connection string — only the table differs, so demo and
 * real rows are physically isolated and the existing DATABASE_URL reaches both.
 * Everyone pointed at the shared dev database sees the same seeded demo table;
 * nobody has to re-provision or re-seed.
 *
 * The mode covers every sink that can outlive the process, not just the
 * database — swapping only the table still let a demo write blobs beside real
 * users' files and send real SES mail to real people. See `applyDataMode` in
 * ./env.ts for the full set (data table, blob container, mail transport).
 *
 * NOTE: tools/setup-postgres.mjs is a plain .mjs script that can't import this
 * compiled module cleanly, so it re-implements this same tiny rule inline. Keep
 * them in sync if the rule changes.
 */

export type DataMode = 'real' | 'demo';

/**
 * Resolve the active data mode from the environment. Anything other than an
 * explicit "demo" (case-insensitive) is treated as "real" — the safe default.
 */
export function resolveDataMode(): DataMode {
  return (process.env.DATA_MODE ?? '').trim().toLowerCase() === 'demo' ? 'demo' : 'real';
}

export function isDemoMode(): boolean {
  return resolveDataMode() === 'demo';
}

/**
 * Blob container for the active mode. Table isolation alone is not enough: an
 * avatar or upload written while demoing would otherwise land in the same blob
 * container as real users' files. Demo gets its own.
 */
export function resolveBlobContainer(realContainer: string): string {
  if (resolveDataMode() !== 'demo') return realContainer;
  const override = (process.env.DEMO_BLOB_CONTAINER ?? '').trim();
  return override || `${realContainer}-demo`;
}

/** Suffix appended to the real Postgres table name to name the demo one. */
const DEMO_TABLE_SUFFIX = '_demo';

/**
 * Given the real `documents` table name, return the table the active mode
 * should use. Demo mode appends "_demo" (SQL identifiers are lowercase by
 * convention), so demo and real rows live in physically separate tables on the
 * same database.
 */
export function resolveDataTable(realTable: string): string {
  if (resolveDataMode() !== 'demo') return realTable;
  const override = (process.env.DEMO_DATA_TABLE ?? '').trim();
  return override || `${realTable}${DEMO_TABLE_SUFFIX}`;
}
