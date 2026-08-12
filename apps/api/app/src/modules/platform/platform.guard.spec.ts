import { ExecutionContext, NotFoundException } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import { PlatformOperatorGuard } from './platform.guard.js';

const ctxFor = (email?: string): ExecutionContext =>
  ({
    switchToHttp: () => ({ getRequest: () => (email ? { user: { email } } : {}) }),
  }) as unknown as ExecutionContext;

/** The guard only ever asks the config one question, so that is all we stub. */
const withOperators = (...operators: string[]): PlatformOperatorGuard =>
  new PlatformOperatorGuard({
    isPlatformOperator: (email?: string | null) =>
      !!email && operators.includes(email.trim().toLowerCase()),
  } as AppConfigService);

describe('PlatformOperatorGuard', () => {
  it('lets a listed operator through', () => {
    expect(withOperators('abhi@bmuse.com').canActivate(ctxFor('abhi@bmuse.com'))).toBe(true);
  });

  it('ignores case and padding on the caller address', () => {
    expect(withOperators('abhi@bmuse.com').canActivate(ctxFor('  Abhi@BMuse.com '))).toBe(true);
  });

  it('hides the route from a customer admin', () => {
    // 404 rather than 403 on purpose: 403 confirms the surface exists and names
    // the class of address worth attacking.
    expect(() => withOperators('abhi@bmuse.com').canActivate(ctxFor('owner@example.com'))).toThrow(
      NotFoundException,
    );
  });

  it('hides the route from an unauthenticated request', () => {
    expect(() => withOperators('abhi@bmuse.com').canActivate(ctxFor())).toThrow(NotFoundException);
  });

  it('grants nobody when the allowlist is unset', () => {
    expect(() => withOperators().canActivate(ctxFor('abhi@bmuse.com'))).toThrow(NotFoundException);
  });
});
