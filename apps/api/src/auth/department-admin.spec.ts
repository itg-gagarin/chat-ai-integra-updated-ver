import 'reflect-metadata';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { EmailChannelController } from '../email/email-channel.controller';
import { DEFAULT_EMAIL_TEAM } from '../email/email-rules';
import { KnowledgeController } from '../knowledge/knowledge.controller';
import { PicController } from '../pic/pic.controller';
import { DepartmentSettingsController } from '../rules/department-settings.controller';
import { RulePolicyController } from '../rules/rule-policy.controller';
import { RulesController } from '../rules/rules.controller';
import type { AuthPrincipal } from './auth-token.service';
import { scopeOf } from './departments';
import { ROLES_METADATA_KEY } from './roles.decorator';
import { UnscopedOnlyGuard } from './unscoped-only.guard';

/** What a department admin may reach: its own department's settings, and no other one's (2026-12-23). */
const audit = { user: { sub: 'a', email: 'audit@integra.test', name: 'A', role: 'DEPARTMENT_ADMIN', departments: ['INTERNAL_AUDIT'] } as unknown as AuthPrincipal };
type Handlers = Record<string, object>;
const rolesOf = (target: Function, method: string) =>
  (Reflect.getMetadata(ROLES_METADATA_KEY, (target.prototype as Handlers)[method]!) ?? Reflect.getMetadata(ROLES_METADATA_KEY, target)) as string[] | undefined;
const guardsOf = (target: Function, method: string) => [
  ...(Reflect.getMetadata(GUARDS_METADATA, target) ?? []), ...(Reflect.getMetadata(GUARDS_METADATA, (target.prototype as Handlers)[method]!) ?? []),
] as unknown[];
const ID = '00000000-0000-4000-8000-000000000001';

describe('department admin', () => {
  it('is limited even if its departments went missing', () => {
    expect(scopeOf({ ...audit.user, departments: [] })).toEqual({ all: false, categories: [] });
  });

  it.each([
    [RulePolicyController, ['overview', 'versions', 'audit', 'version', 'createDraft', 'saveDraft', 'validate', 'simulate', 'discard', 'publish', 'rollback']],
    [RulesController, ['list', 'sources', 'versions', 'get', 'simulate', 'validate', 'reload']],
    [EmailChannelController, ['get', 'rules', 'saveRules', 'tryIt']],
  ] as const)('keeps a limited account away from every department\'s rules in %o', (target, methods) => {
    for (const method of methods) expect(guardsOf(target, method), method).toContain(UnscopedOnlyGuard);
  });

  it.each([
    [DepartmentSettingsController, ['get', 'save']], [EmailChannelController, ['department', 'saveDepartment']],
    [PicController, ['create', 'update', 'remove', 'savePerson', 'removePerson']], [KnowledgeController, ['archive', 'restore']],
  ] as const)('opens the department settings of %o to it and to a super admin only', (target, methods) => {
    for (const method of methods) expect(rolesOf(target, method), method).toEqual(['SUPER_ADMIN', 'DEPARTMENT_ADMIN']);
  });

  it('refuses another department\'s settings before the service is asked', async () => {
    const policy = { departmentSettings: vi.fn(() => ({ code: 'INTERNAL_AUDIT' })), saveDepartmentSettings: vi.fn() };
    const controller = new DepartmentSettingsController(policy as never);
    expect(() => controller.get(audit, 'HR')).toThrow(ForbiddenException);
    await expect(controller.save(audit, 'HR', { revision: 'x', policy: {} })).rejects.toBeInstanceOf(ForbiddenException);
    expect(policy.departmentSettings).not.toHaveBeenCalled();
    expect(policy.saveDepartmentSettings).not.toHaveBeenCalled();
    expect(controller.get(audit, 'INTERNAL_AUDIT')).toEqual({ data: { code: 'INTERNAL_AUDIT' } });
  });

  it('changes PICs of its own department only', async () => {
    const registry = {
      list: vi.fn(async () => [{ id: ID, category: 'HR' }, { id: `${ID.slice(0, -1)}2`, category: 'INTERNAL_AUDIT' }]),
      create: vi.fn(async (body: unknown) => body), update: vi.fn(async () => ({})), remove: vi.fn(async () => ({})),
    };
    const controller = new PicController(registry as never, {} as never);
    const body = { name: 'A', wa_number: '1', email: 'a@integra.test', priority: 1, active: true };
    await expect(controller.create(audit, { ...body, category: 'HR' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.update(audit, ID, { name: 'B' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.remove(audit, ID)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.remove(audit, `${ID.slice(0, -1)}9`)).rejects.toBeInstanceOf(NotFoundException);
    expect([registry.create, registry.update, registry.remove].every((call) => call.mock.calls.length === 0)).toBe(true);
    await controller.create(audit, { ...body, category: 'INTERNAL_AUDIT' });
    await controller.update(audit, `${ID.slice(0, -1)}2`, { name: 'B' });
    expect(registry.create).toHaveBeenCalledOnce();
    expect(registry.update).toHaveBeenCalledOnce();
  });

  it('puts a PIC on teams of its own departments only, and never on one it cannot see', async () => {
    const own = `${ID.slice(0, -1)}2`;
    const registry = {
      list: vi.fn(async () => [{ id: ID, category: 'HR' }, { id: own, category: 'INTERNAL_AUDIT' }]),
      listDestinations: vi.fn(async () => [{ routing_key: 'HR', category: 'HR' }, { routing_key: 'INTERNAL_AUDIT', category: 'INTERNAL_AUDIT' }]),
      savePerson: vi.fn(async () => ({ ids: [own] })), removePerson: vi.fn(async () => ({ ids: [own] })),
    };
    const controller = new PicController(registry as never, {} as never);
    const body = { name: 'A', wa_number: '1', email: 'a@integra.test', contact_share: 'both' as const };
    const mine = [{ routing_key: 'INTERNAL_AUDIT' }];
    await expect(controller.savePerson(audit, { ...body, ids: [], teams: [...mine, { routing_key: 'HR' }] })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.savePerson(audit, { ...body, ids: [own, ID], teams: mine })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.removePerson(audit, { ids: [own, ID] })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.savePerson(audit, { ...body, ids: [], teams: [{ routing_key: 'NOWHERE' }] })).rejects.toThrow('tidak dikenal');
    expect(registry.savePerson).not.toHaveBeenCalled();
    expect(registry.removePerson).not.toHaveBeenCalled();
    await controller.savePerson(audit, { ...body, ids: [own], teams: mine });
    await controller.removePerson(audit, { ids: [own] });
    expect(registry.savePerson).toHaveBeenCalledOnce();
    expect(registry.removePerson).toHaveBeenCalledOnce();
  });

  it('changes the email answers of its own department only', async () => {
    const channel = {
      team: vi.fn(async () => ({ team: DEFAULT_EMAIL_TEAM, revision: 'r' })), saveTeam: vi.fn(), get: vi.fn(async () => ({ mode: 'off', categories: {} })),
    };
    const catalog = { live: () => [{ code: 'INTERNAL_AUDIT' }, { code: 'HR' }] };
    const none = {} as never;
    const controller = new EmailChannelController(channel as never, none, none, none, none, none, catalog as never);
    await expect(controller.department(audit, 'HR')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.saveDepartment(audit, 'HR', { revision: 'r', team: DEFAULT_EMAIL_TEAM })).rejects.toBeInstanceOf(ForbiddenException);
    expect(channel.saveTeam).not.toHaveBeenCalled();
    await expect(controller.saveDepartment(audit, 'INTERNAL_AUDIT', { revision: 'r', team: DEFAULT_EMAIL_TEAM }))
      .resolves.toEqual({ data: { team: DEFAULT_EMAIL_TEAM, revision: 'r', mode: 'off', level: 'nothing' } });
  });
});
