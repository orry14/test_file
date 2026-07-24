#!/usr/bin/env node
/**
 * Standalone Cosmos connectivity check. Loads the same coder.json + .env as
 * the app does and exercises the credentials end-to-end:
 *   1. read database     (auth + database id)
 *   2. read container    (container id + partition key)
 *   3. upsert + read + delete a probe doc (write permission)
 *
 * Usage:  node tools/check-cosmos.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CosmosClient } from '@azure/cosmos';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = join(here, '..');

function loadDotEnv(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}

const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const ok = (s) => `\x1b[32m${s}\x1b[0m`;
const fail = (s) => `\x1b[31m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;

async function main() {
  loadDotEnv(join(appRoot, '.env'));

  const coderPath = join(appRoot, 'src/config/coder.json');
  if (!existsSync(coderPath)) throw new Error(`coder.json not found at ${coderPath}`);
  const coder = JSON.parse(readFileSync(coderPath, 'utf-8'));

  const cfg = coder.cosmosDb;
  if (!cfg) throw new Error('cosmosDb block missing in coder.json');
  const { url, databaseName } = cfg;
  // DATA_MODE=demo → check the demo container instead of the real one.
  // Mirrors src/config/data-mode.ts (kept in sync by hand — plain .mjs tool).
  const dataMode = (process.env.DATA_MODE ?? '').trim().toLowerCase() === 'demo' ? 'demo' : 'real';
  const dataContainerName =
    dataMode === 'demo'
      ? (process.env.DEMO_DATA_CONTAINER || '').trim() || `${cfg.dataContainerName}-Demo`
      : cfg.dataContainerName;
  const key = process.env.COSMOS_DB_KEY || cfg.key;

  console.log(bold('Cosmos config'));
  console.log(`  dataMode:          ${dataMode}`);
  console.log(`  url:               ${url || dim('(empty)')}`);
  console.log(`  databaseName:      ${databaseName || dim('(empty)')}`);
  console.log(`  dataContainerName: ${dataContainerName || dim('(empty)')}`);
  console.log(
    `  key (env or json): ${key ? `${key.slice(0, 6)}…(${key.length} chars)` : dim('(empty)')}`,
  );
  console.log();

  if (!url || !databaseName || !dataContainerName) {
    console.error(fail('✗ Missing required fields in coder.json#cosmosDb'));
    process.exit(2);
  }
  if (!key) {
    console.error(
      fail('✗ No key found. Put COSMOS_DB_KEY in app/.env for local dev, ') +
        '\n  or use managed identity in prod (this script does not test AAD).',
    );
    process.exit(2);
  }

  const client = new CosmosClient({ endpoint: url, key });

  // Step 1 — database read
  process.stdout.write('1. reading database… ');
  try {
    const { resource } = await client.database(databaseName).read();
    console.log(ok('✓'), dim(`id=${resource.id}`));
  } catch (err) {
    console.log(fail('✗'));
    console.error(fail(`   ${err.code ?? ''} ${err.message}`));
    if (err.code === 404) {
      console.error(dim('   → database does not exist. Create it in Azure Portal.'));
    } else if (err.code === 401 || err.code === 403) {
      console.error(dim('   → auth failed. Check COSMOS_DB_KEY in .env.'));
    }
    process.exit(1);
  }

  const database = client.database(databaseName);

  // Step 2 — container read
  process.stdout.write('2. reading container… ');
  try {
    const { resource } = await database.container(dataContainerName).read();
    const pk = resource.partitionKey?.paths?.[0] ?? '?';
    console.log(ok('✓'), dim(`id=${resource.id} partitionKey=${pk}`));
    if (pk !== '/pk') {
      console.warn(
        `   ${fail('⚠')} expected partition key "/pk" — got "${pk}". The Cosmos repositories ` +
          `in this project will write to a "pk" field; you'll need to either recreate the ` +
          `container with /pk or update the repos.`,
      );
    }
  } catch (err) {
    console.log(fail('✗'));
    console.error(fail(`   ${err.code ?? ''} ${err.message}`));
    if (err.code === 404) {
      console.error(
        dim(`   → container "${dataContainerName}" does not exist in database "${databaseName}".`),
      );
    }
    process.exit(1);
  }

  const container = database.container(dataContainerName);

  // Step 3 — write probe
  const probeId = `probe-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const probe = { id: probeId, pk: probeId, type: 'probe', _ttl: 30 };
  process.stdout.write('3. upsert probe doc… ');
  try {
    await container.items.upsert(probe);
    console.log(ok('✓'), dim(`id=${probeId}`));
  } catch (err) {
    console.log(fail('✗'));
    console.error(fail(`   ${err.code ?? ''} ${err.message}`));
    if (err.code === 403) console.error(dim('   → write permission missing on the data plane.'));
    process.exit(1);
  }

  process.stdout.write('4. read probe back… ');
  try {
    const { resource } = await container.item(probeId, probeId).read();
    console.log(ok('✓'), dim(`type=${resource.type}`));
  } catch (err) {
    console.log(fail('✗'), fail(`${err.code ?? ''} ${err.message}`));
    process.exit(1);
  }

  process.stdout.write('5. delete probe doc… ');
  try {
    await container.item(probeId, probeId).delete();
    console.log(ok('✓'));
  } catch (err) {
    console.log(fail('✗'), fail(`${err.code ?? ''} ${err.message}`));
    process.exit(1);
  }

  console.log();
  console.log(ok(bold('All checks passed. Cosmos is reachable and writable.')));
}

main().catch((err) => {
  console.error(fail('\nUnhandled error:'), err);
  process.exit(1);
});
