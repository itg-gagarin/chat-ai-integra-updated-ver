import { afterEach, describe, expect, it, vi } from 'vitest';
import { CAREER_LINK } from '../rules/rule-policy.schema';
import { CareerLinkSchema } from './settings.controller';
import { CareerLinkService, withCareerLink } from './career-link.service';

const database = (stored: unknown = null) => {
  const query = vi.fn(async (sql: string) => {
    if (sql.startsWith('SELECT')) return { rows: stored ? [{ value: stored, updated_at: '2026-10-21T02:00:00.000Z', email: 'admin@integra.local' }] : [] };
    return { rows: [], rowCount: 1 };
  });
  return { query };
};

describe('CareerLinkService', () => {
  afterEach(() => vi.useRealTimers());

  it('uses the shipped link until one is set', async () => {
    const service = new CareerLinkService(database() as never);
    await service.onModuleInit();
    expect(service.current()).toBe(CAREER_LINK);
    expect(await service.get()).toMatchObject({ url: CAREER_LINK, is_default: true, default_url: CAREER_LINK });
  });

  it('reads the link saved in Settings, and who saved it', async () => {
    const service = new CareerLinkService(database({ url: 'https://jobs.example.co.id' }) as never);
    await service.onModuleInit();
    expect(service.current()).toBe('https://jobs.example.co.id');
    expect(await service.get()).toMatchObject({ is_default: false, updated_by_email: 'admin@integra.local' });
  });

  it('ignores a stored value that is not an https address', async () => {
    const service = new CareerLinkService(database({ url: 'javascript:alert(1)' }) as never);
    await service.onModuleInit();
    expect(service.current()).toBe(CAREER_LINK);
  });

  it('uses a saved link at once, without waiting for the next refresh', async () => {
    const db = database();
    const service = new CareerLinkService(db as never);
    await service.onModuleInit();
    await service.save('  https://jobs.example.co.id/karier  ', 'admin-1');
    expect(service.current()).toBe('https://jobs.example.co.id/karier');
    const insert = db.query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT'))!;
    expect(insert[1]).toEqual(['career_link', JSON.stringify({ url: 'https://jobs.example.co.id/karier' }), 'admin-1']);
  });

  it('keeps the last good link when the database is unreachable', async () => {
    const failing = { query: vi.fn().mockRejectedValue(new Error('connection refused')) };
    const service = new CareerLinkService(failing as never);
    await service.onModuleInit();
    expect(service.current()).toBe(CAREER_LINK);
  });
});

describe('withCareerLink', () => {
  it('fills the placeholder, and replaces the old link a policy published before Settings spelled out', () => {
    expect(withCareerLink('Lihat {career_link}', 'https://x.co')).toBe('Lihat https://x.co');
    expect(withCareerLink(`Lihat ${CAREER_LINK}`, 'https://x.co')).toBe('Lihat https://x.co');
  });
});

describe('the career link a SUPER_ADMIN may save', () => {
  it.each(['https://career.integragroup-indonesia.com/career', 'https://jobs.example.co.id'])('accepts %s', (url) => {
    expect(CareerLinkSchema.safeParse({ url }).success).toBe(true);
  });

  it.each(['http://insecure.example.com', 'career.integragroup-indonesia.com', 'https://has space.com', 'https://nodot', ''])('refuses %s', (url) => {
    expect(CareerLinkSchema.safeParse({ url }).success).toBe(false);
  });
});
