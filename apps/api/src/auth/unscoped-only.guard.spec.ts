import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';
import { RulePolicyController } from '../rules/rule-policy.controller';
import type { AuthPrincipal } from './auth-token.service';
import { UnscopedOnlyGuard } from './unscoped-only.guard';

/**
 * docs/DEPARTMENT-SCOPING-PLAN.md §2: drafting the rule policy is for accounts without a
 * department limit, because the policy applies to every category at once.
 */

const contextFor = (user?: Partial<AuthPrincipal>) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as unknown as ExecutionContext;

describe('UnscopedOnlyGuard', () => {
  it('refuses a rule editor limited to departments', () => {
    expect(() => new UnscopedOnlyGuard().canActivate(contextFor({ role: 'RULE_EDITOR', departments: ['SALES'] })))
      .toThrow(ForbiddenException);
  });

  it.each([
    ['a rule editor without departments', { role: 'RULE_EDITOR', departments: [] }],
    ['a super admin', { role: 'SUPER_ADMIN', departments: [] }],
  ] as const)('lets %s through', (_who, user) => {
    expect(new UnscopedOnlyGuard().canActivate(contextFor(user as Partial<AuthPrincipal>))).toBe(true);
  });

  it('guards the whole rule policy, reading included: it holds every department\'s rules', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, RulePolicyController)).toContain(UnscopedOnlyGuard);
  });
});
