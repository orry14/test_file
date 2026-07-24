import { CosmosClient, Container, Database } from '@azure/cosmos';
import { DefaultAzureCredential } from '@azure/identity';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';

/**
 * CosmosDB client wrapper. Mirrors the connect-api pattern:
 *
 *   - Non-secret config (`url`, `databaseName`, `dataContainerName`) lives in
 *     `src/config/coder.json` (gitignored) under `cosmosDb`.
 *   - The account key is **never** stored in JSON — it's read from
 *     `process.env.COSMOS_DB_KEY` in dev. In hosted envs the key stays unset
 *     and we authenticate via `DefaultAzureCredential` (managed identity).
 *
 * Single container model: all documents live in `dataContainerName` and are
 * distinguished by a `type` field on each doc.
 */
@Injectable()
export class CosmosService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CosmosService.name);
  private client: CosmosClient | null = null;
  private database: Database | null = null;

  constructor(private readonly cfg: AppConfigService) {}

  /**
   * On boot, verify the container's `defaultTtl` is `-1` (off-by-default with
   * per-doc opt-in). This is the setting OTPs + OAuth states rely on to
   * auto-expire — if anyone flips it to a positive number every doc starts
   * expiring; if they flip it to `undefined`, no doc ever expires (OTPs
   * become valid forever, brute-force window opens).
   *
   * The check is best-effort: connection failures don't block boot, but a
   * misconfigured container logs a loud warning at startup.
   */
  async onModuleInit(): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      const { resource } = await this.dataContainer().read();
      const ttl = resource?.defaultTtl;
      if (ttl !== -1) {
        this.logger.warn(
          `Cosmos container "${this.cfg.cosmosDb.dataContainerName}" has defaultTtl=${ttl ?? 'unset'}; ` +
            'expected -1 (off-by-default, per-doc opt-in). OTPs and OAuth state rely on this — ' +
            'set Default TTL = On (no default) in Azure Portal.',
        );
      }
    } catch (err) {
      this.logger.warn(
        `Could not verify container TTL config: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }
  }

  isConfigured(): boolean {
    return this.cfg.isCosmosConfigured();
  }

  private ensureClient(): Database {
    if (this.database) return this.database;
    if (!this.isConfigured()) {
      throw new Error(
        'CosmosDB is not configured — set cosmosDb.url / cosmosDb.databaseName / ' +
          'cosmosDb.dataContainerName in coder.json (and COSMOS_DB_KEY in .env for local dev)',
      );
    }

    const { url, databaseName } = this.cfg.cosmosDb;
    const key = process.env.COSMOS_DB_KEY || this.cfg.cosmosDb.key;

    this.client = new CosmosClient(
      key
        ? { endpoint: url, key }
        : { endpoint: url, aadCredentials: new DefaultAzureCredential() },
    );
    this.database = this.client.database(databaseName);
    this.logger.log(
      `CosmosDB client initialised (database=${databaseName}, auth=${key ? 'key' : 'managed-identity'})`,
    );
    return this.database;
  }

  /** The single data container — see class comment for the single-container model. */
  dataContainer(): Container {
    return this.ensureClient().container(this.cfg.cosmosDb.dataContainerName);
  }

  /** Escape hatch — get any container by name, for the rare case it's needed. */
  container(name: string): Container {
    return this.ensureClient().container(name);
  }

  onModuleDestroy(): void {
    this.client?.dispose();
    this.client = null;
    this.database = null;
  }
}
