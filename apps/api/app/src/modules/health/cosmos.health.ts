import { Injectable } from '@nestjs/common';
import { HealthIndicator, HealthIndicatorResult, HealthCheckError } from '@nestjs/terminus';
import { CosmosService } from '../cosmos/cosmos.service.js';

/**
 * Cheapest probe Cosmos exposes: reading the database resource itself. It
 * exercises the network path, credentials/managed identity, and the database
 * id all at once, with no query against the container so RU cost is minimal.
 *
 * If the API can't reach Cosmos, readiness fails — Kubernetes / load
 * balancers should then drop the pod from rotation rather than serve 5xx to
 * users.
 */
@Injectable()
export class CosmosHealthIndicator extends HealthIndicator {
  constructor(private readonly cosmos: CosmosService) {
    super();
  }

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    if (!this.cosmos.isConfigured()) {
      throw new HealthCheckError(
        'Cosmos not configured',
        this.getStatus(key, false, {
          reason: 'cosmosDb.url / databaseName / dataContainerName not set',
        }),
      );
    }

    try {
      await this.cosmos.dataContainer().database.read();
      return this.getStatus(key, true);
    } catch (err) {
      const code = (err as { code?: number }).code;
      const message = err instanceof Error ? err.message : String(err);
      throw new HealthCheckError(
        'Cosmos unreachable',
        this.getStatus(key, false, { code, message }),
      );
    }
  }
}
