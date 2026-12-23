import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { RolesGuard } from '../auth/roles.guard';
import { UnscopedOnlyGuard } from '../auth/unscoped-only.guard';
import { ROLES_METADATA_KEY, type AdminRole } from '../auth/roles.decorator';
import { AdminGuard } from './admin.guard';
import { RulePolicyController } from './rule-policy.controller';
import { RulesController } from './rules.controller';
import { RulesModule } from './rules.module';

type Handler = (...args: never[]) => unknown;

const ROLES: AdminRole[] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST', 'VIEWER'];

const principal = (role: AdminRole): AuthPrincipal => ({
  sub: `user-${role}`, email: `${role.toLowerCase()}@integra.test`, name: role, role,
  iat: 0, exp: 0, iss: 'integra-ai', aud: 'integra-dashboard',
});

/** A context that points at the REAL controller handler, so the test follows the real metadata. */
const contextFor = (target: object, method: string, user?: AuthPrincipal): ExecutionContext => ({
  getHandler: () => (target as Record<string, Handler>)[method]!,
  getClass: () => target.constructor,
  switchToHttp: () => ({ getRequest: () => ({ user, headers: {} }) }),
} as unknown as ExecutionContext);

const guard = new RolesGuard(new Reflector());

const allows = (target: object, method: string, role: AdminRole): boolean => {
  try {
    return guard.canActivate(contextFor(target, method, principal(role))) === true;
  } catch (error) {
    if (error instanceof ForbiddenException) return false;
    throw error;
  }
};

/**
 * The guard is driven through the actual controller prototypes rather than through synthetic
 * handlers, so a decorator that is removed or moved to the wrong method fails these tests. What
 * React shows or hides is irrelevant here: this is the only place the answer is decided.
 */
describe('rule policy RBAC', () => {
  const policyController = RulePolicyController.prototype;
  const rulesController = RulesController.prototype;

  const READ = ['overview', 'versions', 'audit', 'version'];
  const DRAFT = ['createDraft', 'saveDraft', 'validate', 'simulate', 'discard'];
  const ACTIVATE = ['publish', 'rollback'];

  it.each(READ)('lets every admin role read %s', (method) => {
    for (const role of ROLES) expect(allows(policyController, method, role)).toBe(true);
  });

  it.each(DRAFT)('lets only RULE_EDITOR and SUPER_ADMIN reach %s', (method) => {
    expect(allows(policyController, method, 'RULE_EDITOR')).toBe(true);
    expect(allows(policyController, method, 'SUPER_ADMIN')).toBe(true);
    for (const role of ['DEPARTMENT_ADMIN', 'VIEWER', 'ANALYST', 'KNOWLEDGE_EDITOR'] as AdminRole[]) {
      expect(allows(policyController, method, role)).toBe(false);
    }
  });

  it.each(ACTIVATE)('lets only SUPER_ADMIN reach %s', (method) => {
    expect(allows(policyController, method, 'SUPER_ADMIN')).toBe(true);
    for (const role of ['DEPARTMENT_ADMIN', 'RULE_EDITOR', 'VIEWER', 'ANALYST', 'KNOWLEDGE_EDITOR'] as AdminRole[]) {
      expect(allows(policyController, method, role)).toBe(false);
    }
  });

  it('a RULE_EDITOR can draft but cannot publish or roll back', () => {
    for (const method of DRAFT) expect(allows(policyController, method, 'RULE_EDITOR')).toBe(true);
    for (const method of ACTIVATE) expect(allows(policyController, method, 'RULE_EDITOR')).toBe(false);
  });

  it.each(['VIEWER', 'ANALYST'] as AdminRole[])('a %s can read everything and mutate nothing', (role) => {
    for (const method of READ) expect(allows(policyController, method, role)).toBe(true);
    for (const method of [...DRAFT, ...ACTIVATE]) expect(allows(policyController, method, role)).toBe(false);
    expect(allows(rulesController, 'reload', role)).toBe(false);
  });

  it('a SUPER_ADMIN can perform every action, including the YAML reload', () => {
    for (const method of [...READ, ...DRAFT, ...ACTIVATE]) expect(allows(policyController, method, 'SUPER_ADMIN')).toBe(true);
    expect(allows(rulesController, 'reload', 'SUPER_ADMIN')).toBe(true);
  });

  it('moves the YAML reload to SUPER_ADMIN only', () => {
    expect(allows(rulesController, 'reload', 'SUPER_ADMIN')).toBe(true);
    for (const role of ['RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST', 'VIEWER'] as AdminRole[]) {
      expect(allows(rulesController, 'reload', role)).toBe(false);
    }
  });

  it('leaves the read-only rule endpoints reachable by every admin role', () => {
    for (const method of ['list', 'sources', 'get', 'simulate', 'validate']) {
      for (const role of ROLES) expect(allows(rulesController, method, role)).toBe(true);
    }
  });

  it('explains the refusal in terms an operator can act on', () => {
    expect(() => guard.canActivate(contextFor(policyController, 'publish', principal('RULE_EDITOR'))))
      .toThrow(/Role RULE_EDITOR tidak berwenang\. Dibutuhkan: SUPER_ADMIN/);
  });

  // --- the machine principal ---------------------------------------------------------------

  describe('service token', () => {
    const serviceRequest = (token: string) => ({ headers: { 'x-service-token': token } } as { headers: Record<string, string | undefined>; user?: AuthPrincipal });

    const adminContext = (request: object): ExecutionContext => ({
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext);

    it('authenticates the worker without resolving a person', async () => {
      process.env.AI_SERVICE_TOKEN = 'worker-token';
      const request = serviceRequest('worker-token');
      const untouched = () => { throw new Error('should not be called'); };
      await expect(new AdminGuard({ verify: untouched } as never, { activePrincipal: untouched } as never).canActivate(adminContext(request))).resolves.toBe(true);
      expect(request.user).toBeUndefined();
    });

    it('is refused by every role-restricted handler, so the worker can never publish', () => {
      for (const method of [...DRAFT, ...ACTIVATE]) {
        expect(() => guard.canActivate(contextFor(policyController, method, undefined)))
          .toThrow(/hanya untuk pengguna yang login, bukan untuk service token/);
      }
      expect(() => guard.canActivate(contextFor(rulesController, 'reload', undefined))).toThrow(ForbiddenException);
    });
  });

  // --- the decorators themselves -----------------------------------------------------------

  it('declares the required roles on the handler, where the guard reads them', () => {
    const rolesOn = (target: object, method: string) =>
      Reflect.getMetadata(ROLES_METADATA_KEY, (target as Record<string, Handler>)[method]!) as AdminRole[] | undefined;
    expect(rolesOn(policyController, 'publish')).toEqual(['SUPER_ADMIN']);
    expect(rolesOn(policyController, 'rollback')).toEqual(['SUPER_ADMIN']);
    expect(rolesOn(rulesController, 'reload')).toEqual(['SUPER_ADMIN']);
    expect(rolesOn(policyController, 'saveDraft')).toEqual(['SUPER_ADMIN', 'RULE_EDITOR']);
    // Read handlers carry nothing, which the guard treats as "any authenticated admin".
    expect(rolesOn(policyController, 'overview')).toBeUndefined();
  });

  /**
   * Product routing has no endpoints of its own: it is a document inside the policy snapshot, so
   * editing it is a draft save and activating it is a publish. This pins that — a future refactor
   * that gave product groups their own un-guarded controller would fail here.
   */
  describe('product routing uses the same gates as the rest of the policy', () => {
    it('is edited through saveDraft, which only RULE_EDITOR and SUPER_ADMIN may reach', () => {
      expect(allows(policyController, 'saveDraft', 'RULE_EDITOR')).toBe(true);
      expect(allows(policyController, 'saveDraft', 'SUPER_ADMIN')).toBe(true);
      for (const role of ['DEPARTMENT_ADMIN', 'VIEWER', 'ANALYST', 'KNOWLEDGE_EDITOR'] as AdminRole[]) {
        expect(allows(policyController, 'saveDraft', role)).toBe(false);
      }
    });

    it('goes live only through publish and rollback, which only SUPER_ADMIN may reach', () => {
      for (const method of ['publish', 'rollback']) {
        expect(allows(policyController, method, 'SUPER_ADMIN')).toBe(true);
        expect(allows(policyController, method, 'RULE_EDITOR')).toBe(false);
      }
    });

    it('is readable — and simulable only by a drafter — through the same handlers', () => {
      for (const role of ROLES) expect(allows(policyController, 'overview', role)).toBe(true);
      expect(allows(policyController, 'simulate', 'RULE_EDITOR')).toBe(true);
      expect(allows(policyController, 'simulate', 'ANALYST')).toBe(false);
    });

    it('exposes no product-routing endpoint of its own', () => {
      const handlers = Object.getOwnPropertyNames(RulePolicyController.prototype)
        .filter((name) => name !== 'constructor');
      expect(handlers.some((name) => /product/i.test(name))).toBe(false);
    });
  });

  it('runs every guard on both controllers, so authentication cannot be skipped', () => {
    for (const controller of [RulePolicyController, RulesController]) {
      const guards = Reflect.getMetadata('__guards__', controller) as unknown[] | undefined;
      expect(guards).toEqual([AdminGuard, RolesGuard, UnscopedOnlyGuard]);
    }
  });

  /**
   * `/rules/policy` would be swallowed by RulesController's `GET /rules/:id` if the controllers
   * were registered the other way round, and the symptom — "the editor sees a 404 for rule
   * 'policy'" — is a long way from the cause.
   */
  it('registers the policy controller ahead of the generic rules controller', () => {
    expect(Reflect.getMetadata('path', RulePolicyController)).toBe('api/v1/rules/policy');
    expect(Reflect.getMetadata('path', RulesController)).toBe('api/v1/rules');
    const registered = Reflect.getMetadata('controllers', RulesModule) as unknown[];
    expect(registered.indexOf(RulePolicyController)).toBeLessThan(registered.indexOf(RulesController));
  });
});
