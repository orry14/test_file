import { Injectable } from '@nestjs/common';
import { PostgresBaseRepository, type SearchDocHit } from '../postgres/postgres-base.repository.js';

/**
 * The raw full-text read behind SearchService. Postgres is where the
 * `search_tsv` sidecar lives; the in-memory driver has no index and answers
 * with nothing rather than pretending — a dev deployment simply has no
 * search, the same way it has no TTL sweep.
 */
@Injectable()
export class SearchRepository {
  async search(
    _types: string[],
    _query: string,
    _opts: { limit?: number; offset?: number; pkIn?: string[] },
  ): Promise<SearchDocHit<unknown>[]> {
    return [];
  }
}

@Injectable()
export class PostgresSearchRepository extends SearchRepository {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  override search(
    types: string[],
    query: string,
    opts: { limit?: number; offset?: number; pkIn?: string[] },
  ): Promise<SearchDocHit<unknown>[]> {
    return this.base.searchDocs(types, query, opts);
  }
}
