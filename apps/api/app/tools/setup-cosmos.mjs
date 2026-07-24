#!/usr/bin/env node
/**
 * One-shot Cosmos provisioner — creates the database + container that
 * coder.json points at, with the partition key + TTL settings the app
 * expects.
 *
 * Idempotent: re-running on an existing database/container is a no-op.
 *
 * Usage:  node tools/setup-cosmos.mjs
 *
 * Permissions note: this uses control-plane operations (createIfNotExists),
 * which require an account key OR Cosmos DB Operator RBAC. Local dev with
 * the key in .env satisfies that. Production should provision via Bicep /
 * Terraform / Portal — never run this script against prod with a managed
 * identity that only has data-plane access.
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
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    const v = t
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (!(k in process.env)) process.env[k] = v;
  }
}

const ok = (s) => `\x1b[32m${s}\x1b[0m`;
const fail = (s) => `\x1b[31m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;

async function main() {
  loadDotEnv(join(appRoot, '.env'));
  const coder = JSON.parse(readFileSync(join(appRoot, 'src/config/coder.json'), 'utf-8'));
  const { url, databaseName } = coder.cosmosDb;
  // DATA_MODE=demo → provision the demo container instead of the real one.
  // Mirrors src/config/data-mode.ts (kept in sync by hand — plain .mjs tool).
  const dataMode = (process.env.DATA_MODE ?? '').trim().toLowerCase() === 'demo' ? 'demo' : 'real';
  const realContainer = coder.cosmosDb.dataContainerName;
  const dataContainerName =
    dataMode === 'demo'
      ? (process.env.DEMO_DATA_CONTAINER || '').trim() || `${realContainer}-Demo`
      : realContainer;
  const key = process.env.COSMOS_DB_KEY || coder.cosmosDb.key;

  console.log(bold('Cosmos config'));
  console.log(`  dataMode:          ${dataMode}`);
  console.log(`  url:               ${url}`);
  console.log(`  databaseName:      ${databaseName}`);
  console.log(`  dataContainerName: ${dataContainerName}`);
  console.log(
    `  key:               ${key ? `${key.slice(0, 6)}…(${key.length} chars)` : dim('(empty)')}`,
  );
  console.log();

  if (!url || !databaseName || !dataContainerName || !key) {
    console.error(
      fail(
        '✗ coder.json/.env incomplete — need url, databaseName, dataContainerName, COSMOS_DB_KEY',
      ),
    );
    process.exit(2);
  }

  const client = new CosmosClient({ endpoint: url, key });

  process.stdout.write(`1. createIfNotExists database "${databaseName}"… `);
  const { database, statusCode: dbStatus } = await client.databases.createIfNotExists({
    id: databaseName,
  });
  console.log(ok('✓'), dim(dbStatus === 201 ? 'created' : 'already existed'));

  process.stdout.write(
    `2. createIfNotExists container "${dataContainerName}" (pk=/pk, defaultTtl=-1)… `,
  );
  const { container, statusCode: ctStatus } = await database.containers.createIfNotExists(
    {
      id: dataContainerName,
      partitionKey: { paths: ['/pk'], kind: 'Hash' },
      // -1 means "TTL is enabled on the container, but no default expiry —
      // individual docs that set `ttl` will expire, everything else lives
      // forever." Required for OTPs + OAuth state.
      defaultTtl: -1,
    },
    // Throughput omitted on purpose: account-default (serverless or shared
    // database throughput) — caller-provisioned containers in fixed RU
    // accounts can pass `{ offerThroughput: 400 }` here if needed.
  );
  console.log(ok('✓'), dim(ctStatus === 201 ? 'created' : 'already existed'));

  process.stdout.write('3. read back container settings… ');
  const { resource } = await container.read();
  const pk = resource?.partitionKey?.paths?.[0];
  const ttl = resource?.defaultTtl;
  console.log(ok('✓'), dim(`partitionKey=${pk}, defaultTtl=${ttl ?? 'unset'}`));

  if (pk !== '/pk') {
    console.warn(
      `   ${fail('⚠')}  partition key is ${pk}, not /pk. App writes to a "pk" field — this won't work.`,
    );
  }
  if (ttl !== -1) {
    console.warn(
      `   ${fail('⚠')}  defaultTtl is ${ttl ?? 'unset'}, not -1. OTPs/OAuth state won't auto-expire — fix in Portal.`,
    );
  }

  console.log();
  console.log(ok(bold('Cosmos is provisioned and ready. Try: node tools/check-cosmos.mjs')));
}

main().catch((err) => {
  console.error(fail('\nProvisioning failed:'), err.message || err);
  if (err.code === 403) {
    console.error(
      dim(
        "   → 403 means the key/role doesn't have control-plane permission. Use an account key, not a data-plane RBAC role.",
      ),
    );
  }
  process.exit(1);
});
