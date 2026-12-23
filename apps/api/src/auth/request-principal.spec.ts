import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AuthTokenService } from './auth-token.service';
import { AdminGuard } from '../rules/admin.guard';
import { SettingsController } from '../settings/settings.controller';
import { KnowledgeController } from '../knowledge/knowledge.controller';

/**
 * The one contract between a guard and a controller: which property on the request holds the
 * signed-in person.
 *
 * This is worth a test because getting it wrong is invisible. `request.principal` instead of
 * `request.user` type-checks, returns no error, and produces a perfectly successful response —
 * it just records every change as having no author. Testing mode shipped that way and nobody
 * noticed until the `app_settings` row was read back and `updated_by` was null.
 *
 * So the request here is not hand-written. It is whatever AdminGuard actually produces, which is
 * what makes the test fail if the guard ever renames the property rather than only if a
 * controller does.
 */
describe('request principal wiring', () => {
  const SECRET = 'a-test-signing-secret-that-is-long-enough';
  const config = {
    get: (key: string, fallback?: unknown) => (key === 'JWT_EXPIRES_IN_SECONDS' ? 3600 : fallback),
    getOrThrow: () => SECRET,
  };
  const tokens = new AuthTokenService(config as never);

  /** Runs the real guard over a real token and hands back the request it decorated. */
  // The account as the database holds it; AdminGuard reads it on every request (Tahap 1).
  const accounts = { activePrincipal: async (claims: object) => ({ ...claims, departments: [] }) };

  const authenticate = async (role: 'SUPER_ADMIN' = 'SUPER_ADMIN') => {
    const { access_token } = tokens.sign({
      id: '11111111-1111-4111-8111-111111111111', email: 'boss@integra.test', display_name: 'Boss', role,
    });
    const request: Record<string, unknown> = { headers: { authorization: `Bearer ${access_token}` } };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as ExecutionContext;

    await expect(new AdminGuard(tokens, accounts as never).canActivate(context)).resolves.toBe(true);
    return request;
  };

  it('records the person who changed testing mode, not null', async () => {
    const request = await authenticate();
    const testing = { save: vi.fn().mockResolvedValue({ enabled: true, numbers: [], updated_at: null, updated_by_email: null }) };
    const controller = new SettingsController(testing as never);

    await controller.saveTestingMode(request as never, { enabled: true, numbers: [] });

    // The id, because app_settings.updated_by is a foreign key into admin_users.
    expect(testing.save).toHaveBeenCalledWith({ enabled: true, numbers: [] }, '11111111-1111-4111-8111-111111111111');
  });

  it('records the person who archived or deleted a knowledge document', async () => {
    const request = await authenticate();
    const knowledge = { assertWritable: vi.fn(), archive: vi.fn().mockResolvedValue({}), remove: vi.fn().mockResolvedValue({}) };
    const controller = new KnowledgeController(knowledge as never);

    await controller.archive('doc-1', request as never);
    await controller.remove('doc-1', request as never);

    // The email, because `archived_by` is free text and has to stay readable after the admin
    // account itself is gone.
    expect(knowledge.archive).toHaveBeenCalledWith('doc-1', 'boss@integra.test');
    expect(knowledge.remove).toHaveBeenCalledWith('doc-1', 'boss@integra.test');
  });

  it('falls back to null rather than throwing when no principal was attached', async () => {
    // The service-token path never sets one. A @Roles route refuses it outright, but the handler
    // must not blow up if it is ever called outside a guard chain — a null author is still true.
    const knowledge = { assertWritable: vi.fn(), archive: vi.fn().mockResolvedValue({}) };
    await new KnowledgeController(knowledge as never).archive('doc-1', {} as never);
    expect(knowledge.archive).toHaveBeenCalledWith('doc-1', null);
  });
});
