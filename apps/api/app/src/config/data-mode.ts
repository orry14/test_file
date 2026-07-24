/**
 * Demo-vs-real dataset selection.
 *
 * A single env var, `DATA_MODE`, decides which Cosmos container the app reads
 * and writes. It deliberately does NOT change `TCENV` (which container of
 * *config* to load) — it only swaps the *data* container inside whatever
 * config is already active:
 *
 *   DATA_MODE unset | "real"  →  real data   (cosmosDb.dataContainerName, e.g. "Content")
 *   DATA_MODE="demo"          →  dummy data  (the demo container, e.g. "Content-Demo")
 *
 * Real is the default on purpose: an unconfigured run can never accidentally
 * touch the demo container, and — more importantly — someone who forgets the
 * flag lands on real data rather than silently demoing an empty dataset.
 *
 * Same Cosmos account, same key, same database — only the container differs, so
 * demo and real data are physically isolated and the existing COSMOS_DB_KEY
 * reaches both. Everyone pointed at the shared dev account sees the same seeded
 * demo container; nobody has to re-provision or re-seed.
 *
 * The mode covers every sink that can outlive the process, not just Cosmos —
 * swapping only the database still let a demo write blobs beside real users'
 * files and send real SES mail to real people. See `applyDataMode` in ./env.ts
 * for the full set (data container, blob container, mail transport).
 *
 * NOTE: the two standalone tools (tools/setup-cosmos.mjs, tools/check-cosmos.mjs)
 * are plain .mjs scripts that can't import this compiled module cleanly, so they
 * re-implement this same tiny rule inline. Keep them in sync if the rule changes.
 */

export type DataMode = 'real' | 'demo';

/** Default suffix appended to the real container name to name the demo one. */
const DEMO_SUFFIX = '-Demo';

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
 * Given the real container name from config, return the container the active
 * mode should use. In demo mode this is `DEMO_DATA_CONTAINER` if set, otherwise
 * `<realContainer><DEMO_SUFFIX>` (e.g. "Content" → "Content-Demo").
 */
export function resolveDataContainer(realContainer: string): string {
  if (resolveDataMode() !== 'demo') return realContainer;
  const override = (process.env.DEMO_DATA_CONTAINER ?? '').trim();
  return override || `${realContainer}${DEMO_SUFFIX}`;
}

/**
 * Blob container for the active mode. Cosmos isolation alone is not enough: an
 * avatar or upload written while demoing would otherwise land in the same blob
 * container as real users' files. Demo gets its own.
 *
 * Azure blob container names must be lowercase, so this suffix is `-demo`
 * rather than the `-Demo` used for Cosmos.
 */
export function resolveBlobContainer(realContainer: string): string {
  if (resolveDataMode() !== 'demo') return realContainer;
  const override = (process.env.DEMO_BLOB_CONTAINER ?? '').trim();
  return override || `${realContainer}-demo`;
}

/** Suffix appended to the real Postgres table name to name the demo one. */
const DEMO_TABLE_SUFFIX = '_demo';

/**
 * Postgres equivalent of {@link resolveDataContainer}: given the real
 * `documents` table name, return the table the active mode should use. Demo
 * mode appends "_demo" (SQL identifiers are lowercase by convention), so demo
 * and real rows live in physically separate tables on the same database — the
 * same isolation the Cosmos container swap provides.
 */
export function resolveDataTable(realTable: string): string {
  if (resolveDataMode() !== 'demo') return realTable;
  const override = (process.env.DEMO_DATA_TABLE ?? '').trim();
  return override || `${realTable}${DEMO_TABLE_SUFFIX}`;
}
