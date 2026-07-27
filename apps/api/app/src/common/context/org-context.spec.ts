import { describe, expect, it } from '@jest/globals';
import { DOC_TYPE, GLOBAL_DOC_TYPES } from '../../modules/storage/doc-types.js';
import {
  currentOrgContextOrNull,
  currentOrgId,
  GLOBAL_ORG,
  runInOrg,
  runUnscoped,
  type OrgContext,
} from './org-context.js';

const ACME: OrgContext = { orgId: 'org-acme', userId: 'user-1', role: 'admin' };
const GLOBEX: OrgContext = { orgId: 'org-globex', userId: 'user-1', role: 'member' };

describe('org context', () => {
  describe('currentOrgId', () => {
    // The fail-closed guarantee. If this ever returns a default instead of
    // throwing, an unscoped code path silently reads the wrong partition.
    it('throws when there is no scope', () => {
      expect(() => currentOrgId()).toThrow(/No org scope/);
    });

    it('returns the active org inside runInOrg', () => {
      expect(runInOrg(ACME, () => currentOrgId())).toBe('org-acme');
    });
  });

  describe('currentOrgContextOrNull', () => {
    it('returns null outside a scope instead of throwing', () => {
      expect(currentOrgContextOrNull()).toBeNull();
    });

    it('exposes the whole context — the role is per-org, not per-user', () => {
      expect(runInOrg(ACME, () => currentOrgContextOrNull())).toEqual(ACME);
      expect(runInOrg(GLOBEX, () => currentOrgContextOrNull()?.role)).toBe('member');
    });
  });

  describe('runInOrg', () => {
    it('nests and restores the outer scope on exit', () => {
      runInOrg(ACME, () => {
        expect(currentOrgId()).toBe('org-acme');
        runInOrg(GLOBEX, () => {
          expect(currentOrgId()).toBe('org-globex');
        });
        expect(currentOrgId()).toBe('org-acme');
      });
      expect(currentOrgContextOrNull()).toBeNull();
    });

    it('survives awaits — the scope follows the async continuation', async () => {
      await runInOrg(ACME, async () => {
        await Promise.resolve();
        expect(currentOrgId()).toBe('org-acme');
      });
    });

    it('does not leak into a sibling async task', async () => {
      // Two overlapping scopes must not see each other; this is the property a
      // module-level "current org" variable would fail.
      const acme = runInOrg(ACME, async () => {
        await new Promise((r) => setTimeout(r, 5));
        return currentOrgId();
      });
      const globex = runInOrg(GLOBEX, async () => currentOrgId());
      expect(await Promise.all([acme, globex])).toEqual(['org-acme', 'org-globex']);
    });

    it('restores the outer scope even when the callback throws', () => {
      runInOrg(ACME, () => {
        expect(() => {
          runInOrg(GLOBEX, () => {
            throw new Error('boom');
          });
        }).toThrow('boom');
        expect(currentOrgId()).toBe('org-acme');
      });
    });
  });

  describe('runUnscoped', () => {
    it('yields GLOBAL_ORG', () => {
      expect(runUnscoped('pre-auth user lookup', () => currentOrgId())).toBe(GLOBAL_ORG);
    });

    it('keeps the caller identity but never grants a role', () => {
      const ctx = runInOrg(ACME, () =>
        runUnscoped('global user record', () => currentOrgContextOrNull()),
      );
      expect(ctx).toEqual({ orgId: GLOBAL_ORG, userId: 'user-1', role: 'admin' });

      const anonymous = runUnscoped('no caller yet', () => currentOrgContextOrNull());
      expect(anonymous).toEqual({ orgId: GLOBAL_ORG, userId: '', role: 'member' });
    });

    it('restores the tenant scope afterwards', () => {
      runInOrg(ACME, () => {
        runUnscoped('global user record', () => currentOrgId());
        expect(currentOrgId()).toBe('org-acme');
      });
    });

    it('rejects an empty reason — the hatch must justify itself', () => {
      expect(() => runUnscoped('', () => currentOrgId())).toThrow(/non-empty reason/);
      expect(() => runUnscoped('   ', () => currentOrgId())).toThrow(/non-empty reason/);
    });
  });

  describe('GLOBAL_ORG', () => {
    it('is the all-zero uuid, which no generator produces', () => {
      expect(GLOBAL_ORG).toBe('00000000-0000-0000-0000-000000000000');
    });
  });
});

describe('GLOBAL_DOC_TYPES', () => {
  // This set IS the tenancy boundary — pin both sides of it so that adding a
  // doc type to it is a deliberate act with a failing test, not a quiet edit.
  it('contains exactly the types that cannot be tenant-scoped', () => {
    expect([...GLOBAL_DOC_TYPES].sort()).toEqual(
      [
        DOC_TYPE.USER,
        DOC_TYPE.ORG,
        DOC_TYPE.OTP,
        DOC_TYPE.GMAIL_OAUTH_STATE,
        DOC_TYPE.JIRA_OAUTH_STATE,
        DOC_TYPE.BITBUCKET_OAUTH_STATE,
        // Suppressions are keyed by bare address and consulted before sign-in
        // (issueOtp) and written by the Resend webhook — both run with no
        // tenant in scope, and an address bounces for every org equally.
        DOC_TYPE.MAIL_SUPPRESSION,
      ].sort(),
    );
  });

  it('leaves the tenancy join rows and all product data tenant-scoped', () => {
    for (const type of [
      DOC_TYPE.ORG_MEMBER,
      DOC_TYPE.INVITE,
      DOC_TYPE.TASK,
      DOC_TYPE.TEAM,
      DOC_TYPE.CHECKIN,
      DOC_TYPE.NOTIFICATION,
      DOC_TYPE.CHAT_MESSAGE,
      DOC_TYPE.GMAIL_ACCOUNT,
      DOC_TYPE.JIRA_ACCOUNT,
      DOC_TYPE.BITBUCKET_ACCOUNT,
    ]) {
      expect(GLOBAL_DOC_TYPES.has(type)).toBe(false);
    }
  });
});
