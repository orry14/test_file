import { Injectable } from '@nestjs/common';
import { HealthIndicator, HealthIndicatorResult, HealthCheckError } from '@nestjs/terminus';
import { PostgresService } from '../postgres/postgres.service.js';

/**
 * Readiness probe for the active documents table.
 *
 * A bare `SELECT 1` only proves the network path, credentials and TLS work — it
 * passes happily against a database where our schema was never created, or
 * where DATABASE_URL points at the wrong database entirely. That is exactly the
 * shape of a bad deploy, and it used to report "up" while every real request
 * 500'd on `relation "documents" does not exist`.
 *
 * So we read the table the repositories actually use. `SELECT 1 FROM <table>
 * LIMIT 1` costs one index-free page touch at most (it stops at the first row,
 * or immediately on an empty table) and fails loudly if the relation is
 * missing, unreadable, or the role lacks SELECT — every failure mode that makes
 * this instance useless. The table name goes into the payload so an operator
 * reading the probe output can tell at a glance which relation was checked,
 * without having to reason about DATA_MODE's demo/real swap.
 *
 * Failing readiness drops the instance from rotation until the dependency
 * recovers, rather than serving 5xx.
 */
@Injectable()
export class PostgresHealthIndicator extends HealthIndicator {
  constructor(private readonly postgres: PostgresService) {
    super();
  }

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    if (!this.postgres.isConfigured()) {
      throw new HealthCheckError(
        'Postgres not configured',
        this.getStatus(key, false, { reason: 'DATABASE_URL / database.url not set' }),
      );
    }

    // Resolved before the try so a malformed identifier (assertIdent throwing)
    // is not mistaken for the database being unreachable.
    const table = this.postgres.table();

    try {
      await this.postgres.query(`SELECT 1 FROM ${table} LIMIT 1`);
      return this.getStatus(key, true, { table });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new HealthCheckError(
        'Postgres table unreachable',
        this.getStatus(key, false, { table, message }),
      );
    }
  }
}
