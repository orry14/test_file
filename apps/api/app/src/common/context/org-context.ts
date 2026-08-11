import { AsyncLocalStorage } from 'node:async_hooks';
// Type-only import: erased at compile time, so `common/context` does not create
// a runtime dependency on `modules/orgs` (which imports this file back). The
// role vocabulary lives with the domain model on purpose — this file owns the
// *scope*, not the meaning of a role.
import type { OrgRole } from '../../modules/orgs/orgs.types.js';

/**
 * The sentinel tenant every genuinely non-tenant-scoped document lives under
 * (see GLOBAL_DOC_TYPES in storage/doc-types.ts): identities, the org records
 * themselves, and the short-lived pre-auth artefacts issued before we know who
 * — or which tenant — the caller is.
 *
 * It is a real, storable value rather than NULL so that `org_id` can be `NOT
 * NULL` and sit at the head of the primary key and every index: a NULLable
 * discriminator would make "is this row scoped?" a three-state question, and
 * three-state questions are how cross-tenant leaks get written.
 *
 * The all-zero UUID is unforgeable in practice — uuid v4/v5 never produce it —
 * so no real org can ever collide with the global partition.
 */
export const GLOBAL_ORG = '00000000-0000-0000-0000-000000000000';

/**
 * Who the current unit of work is acting as, and inside which tenant.
 *
 * One human (one email) can belong to many orgs with a different role in each,
 * so identity alone is never enough to authorize anything — `role` here is the
 * caller's role *in `orgId`*, not a global property of the user.
 */
export interface OrgContext {
  orgId: string;
  userId: string;
  role: OrgRole;
}

/**
 * Module-private on purpose. Nothing outside this file may read or (worse) set
 * the store directly: every entry point is one of the exported `run*` helpers,
 * so "how did this code get a tenant scope?" always has a greppable answer.
 */
const storage = new AsyncLocalStorage<OrgContext>();

/**
 * Enter a tenant scope. Everything `fn` does — including anything it awaits —
 * sees `ctx` until it settles, and sibling requests are unaffected (that is the
 * whole point of AsyncLocalStorage over a module-level "current org" variable,
 * which would be a race condition on a concurrent server).
 */
export function runInOrg<T>(ctx: OrgContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/**
 * The deliberate escape hatch: run `fn` against the GLOBAL_ORG partition rather
 * than a tenant's.
 *
 * `reason` has no behavioural effect — it exists so every use is
 * self-documenting at the call site and so `runUnscoped(` greps to a complete,
 * auditable list of the places we step outside a tenant. An empty reason is
 * rejected rather than tolerated: a hatch nobody has to justify is a hatch that
 * gets used by accident.
 *
 * IMPORTANT — "unscoped" means *the global partition*, not *every partition*.
 * Storage reads made in here still filter on `org_id = GLOBAL_ORG`, so this is
 * the right wrapper for pre-auth work on global documents (users, orgs, OTPs,
 * OAuth states) and the WRONG tool for reading tenant-scoped rows across orgs —
 * that would silently return nothing. A genuine cross-tenant read has to be
 * asked for at the query itself (PostgresBaseRepository.queryDocsAcrossOrgs),
 * where its blast radius is one statement instead of an entire async subtree.
 */
export function runUnscoped<T>(reason: string, fn: () => T): T {
  if (!reason.trim()) {
    throw new Error('runUnscoped requires a non-empty reason — it documents why the scope is safe');
  }
  const outer = storage.getStore();
  const ctx: OrgContext = {
    orgId: GLOBAL_ORG,
    // Keep the caller's identity when there is one so logs and audit fields
    // still attribute the work; '' when there isn't (a pre-auth request has no
    // authenticated user). '' is deliberately not a valid user id, so anything
    // that tries to use it as one fails loudly instead of acting as somebody.
    userId: outer?.userId ?? '',
    // Least privilege: stepping out of a tenant must never be a way to acquire
    // a role you did not already hold.
    role: outer?.role ?? 'member',
  };
  return storage.run(ctx, fn);
}

/**
 * The active tenant, or a thrown error if there isn't one.
 *
 * This is the single most important line in the tenancy change. Storage access
 * outside a tenant scope MUST fail closed: if we returned a default (GLOBAL_ORG,
 * '', undefined) instead of throwing, a handler that forgot to establish scope
 * would still execute its query — reading or writing the wrong partition — and
 * the failure would surface as one tenant seeing another's data rather than as
 * a 500. A loud crash in an unscoped code path is a bug report; a silent
 * fallback is a breach.
 */
export function currentOrgId(): string {
  const ctx = storage.getStore();
  if (!ctx) {
    throw new Error(
      'No org scope: storage was accessed outside runInOrg()/runUnscoped(). ' +
        'This is a programming error — establish the tenant scope at the entry point, ' +
        'or wrap the call in runUnscoped(reason, …) if it is genuinely not tenant-scoped.',
    );
  }
  return ctx.orgId;
}

/**
 * The active context, or null. For callers that legitimately need to *ask*
 * whether they are scoped (logging, diagnostics, code that behaves differently
 * pre-auth) rather than callers that need a tenant to read data — those must use
 * {@link currentOrgId} so the fail-closed guarantee applies to them.
 */
export function currentOrgContextOrNull(): OrgContext | null {
  return storage.getStore() ?? null;
}
