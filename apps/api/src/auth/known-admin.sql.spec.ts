import { describe, expect, it, vi } from 'vitest';
import { knownAdmin } from './known-admin.sql';
import { TestingModeService } from '../settings/testing-mode.service';

/**
 * An admin account that is gone must not take a legitimate action down with it.
 *
 * A token stays valid until it expires, so it outlives the row it names. Writing that id straight
 * into a foreign key turned saving testing mode into a 500 — and the same shape sits under
 * creating a draft, publishing a version, and writing an audit row, where failing the action would
 * be far worse than losing a link to a row that no longer exists.
 *
 * Every one of those tables also stores the actor's email in a plain column, so resolving the id
 * to NULL loses the link and keeps the author. That is exactly what `ON DELETE SET NULL` already
 * says should happen; this only makes the insert agree with it.
 */
describe('knownAdmin', () => {
  it('resolves an id through admin_users rather than trusting it', () => {
    expect(knownAdmin('$3')).toBe('(SELECT id FROM admin_users WHERE id::text = $3)');
  });

  it('compares as text, so a malformed id matches nothing instead of raising', () => {
    // A uuid cast would throw on junk, which is the failure this exists to remove.
    expect(knownAdmin('$1')).not.toMatch(/::uuid/);
    expect(knownAdmin('$1')).toContain('id::text');
  });

  it('is used by every statement that records who acted', async () => {
    // Held by inspection of the SQL each service sends, so a new write that forgets it is visible
    // here rather than at 2am in front of a customer.
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const files = [
      ['../settings/testing-mode.service.ts', ['updated_by']],
      ['../rules/rule-policy-store.service.ts', ['created_by', 'published_by', 'actor_id']],
      ['../labels/label-corrections.service.ts', ['created_by', 'undone_by']],
    ] as const;

    for (const [file, columns] of files) {
      const source = readFileSync(resolve(__dirname, file), 'utf8');
      for (const column of columns) {
        expect(source, `${file} writes ${column}`).toContain('knownAdmin');
      }
    }
  });
});

describe('TestingModeService.save with an unknown actor', () => {
  const harness = (storedActor: string | null) => {
    const statements: string[] = [];
    const database = {
      query: vi.fn(async (sql: string) => {
        statements.push(sql);
        if (sql.trim().startsWith('SELECT')) return { rows: [], rowCount: 0 };
        return { rows: [{ updated_by: storedActor }], rowCount: 1 };
      }),
    };
    const service = new TestingModeService(database as never);
    const logged: string[] = [];
    vi.spyOn((service as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn')
      .mockImplementation((message) => { logged.push(String(message)); });
    return { service, statements, logged };
  };

  it('asks the database to resolve the actor, so a vanished admin cannot fail the write', async () => {
    const { service, statements } = harness(null);
    await service.save({ enabled: true, numbers: [{ wa_number: '08123456789', note: '' }] }, 'gone-from-admin-users');

    const insert = statements.find((sql) => sql.includes('INSERT INTO app_settings'))!;
    expect(insert).toContain('SELECT id FROM admin_users');
    expect(insert).toContain('RETURNING updated_by');
  });

  it('logs the actor that was stored, not the one that was asked for', async () => {
    // The row ends up with no author, so a log line naming one would contradict the very row it
    // exists to explain.
    const { service, logged } = harness(null);
    await service.save({ enabled: false, numbers: [] }, 'gone-from-admin-users');
    expect(JSON.parse(logged[0]!)).toMatchObject({ event: 'testing_mode_changed', actor: null });

    const known = harness('11111111-1111-4111-8111-111111111111');
    await known.service.save({ enabled: false, numbers: [] }, '11111111-1111-4111-8111-111111111111');
    expect(JSON.parse(known.logged[0]!)).toMatchObject({ actor: '11111111-1111-4111-8111-111111111111' });
  });
});
