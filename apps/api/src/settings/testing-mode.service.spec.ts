import { describe, expect, it, vi } from 'vitest';
import { TestingModeService, normaliseWaNumber } from './testing-mode.service';

/**
 * The switch that decides whether an inbound message is processed at all.
 *
 * Two failures matter here and they point in opposite directions: a test session that answers
 * real customers, and a forgotten switch that silently ignores them. The tests below hold both
 * ends — an unlisted number is refused, and the state is never guessed at when the row is
 * missing or malformed.
 */
describe('TestingModeService', () => {
  const service = (row?: Record<string, unknown>) => {
    const query = vi.fn().mockResolvedValue({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
    return { service: new TestingModeService({ query } as never), query };
  };

  const stored = (enabled: boolean, numbers: Array<{ wa_number: string; note?: string }>) => ({
    value: { enabled, numbers }, updated_at: '2026-09-25T08:00:00.000Z', email: 'admin@integra.test',
  });

  describe('when nothing has been configured', () => {
    it('processes everything, because that is the normal state of the system', async () => {
      const { service: testing } = service();
      await expect(testing.get()).resolves.toMatchObject({ enabled: false, numbers: [] });
      await expect(testing.allows('628123456789')).resolves.toEqual({ allowed: true });
    });
  });

  describe('while testing mode is on', () => {
    it('processes a listed number', async () => {
      const { service: testing } = service(stored(true, [{ wa_number: '0812-3456-789', note: 'Rizal' }]));
      await expect(testing.allows('628123456789')).resolves.toEqual({ allowed: true });
    });

    it('refuses a number nobody put on the list', async () => {
      const { service: testing } = service(stored(true, [{ wa_number: '08123456789' }]));
      await expect(testing.allows('628999888777')).resolves.toEqual({ allowed: false, reason: 'not_in_testing_allowlist' });
    });

    it('refuses everything when the list is empty', async () => {
      // Switching it on before adding your own number should be silence, not a half-configured
      // test that answers customers.
      const { service: testing } = service(stored(true, []));
      await expect(testing.allows('628123456789')).resolves.toMatchObject({ allowed: false });
    });

    it.each([
      ['the WhatsApp JID', '628123456789@s.whatsapp.net'],
      ['the local form', '081234-56789'],
      ['the international form', '+62 812 3456 789'],
      ['digits only', '628123456789'],
    ])('recognises %s as the same phone', async (_label, incoming) => {
      const { service: testing } = service(stored(true, [{ wa_number: '0812 3456 789' }]));
      await expect(testing.allows(incoming)).resolves.toEqual({ allowed: true });
    });
  });

  describe('when it is off', () => {
    it('processes a number that is not on the list', async () => {
      const { service: testing } = service(stored(false, [{ wa_number: '08123456789' }]));
      await expect(testing.allows('628999888777')).resolves.toEqual({ allowed: true });
    });
  });

  describe('saving', () => {
    it('drops blanks and collapses the same phone written two ways', async () => {
      const query = vi.fn()
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [stored(true, [{ wa_number: '0812 3456 789', note: 'Rizal' }])], rowCount: 1 });
      const testing = new TestingModeService({ query } as never);

      await testing.save({
        enabled: true,
        numbers: [
          { wa_number: '0812 3456 789', note: 'Rizal' },
          { wa_number: '+62 812-3456-789', note: 'duplikat' },
          { wa_number: '   ', note: 'kosong' },
        ],
      }, null);

      const written = JSON.parse(String(query.mock.calls[0]![1]![1]));
      expect(written.numbers).toEqual([{ wa_number: '0812 3456 789', note: 'Rizal' }]);
      expect(written.enabled).toBe(true);
    });

    it('records who changed it', async () => {
      const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
      await new TestingModeService({ query } as never).save({ enabled: false, numbers: [] }, 'admin-uuid');
      expect(query.mock.calls[0]![1]![2]).toBe('admin-uuid');
    });
  });

  describe('a stored value that does not match the shape', () => {
    it('is read as off rather than trusted', async () => {
      const { service: testing } = service({ value: { enabled: 'yes', numbers: 'semua' }, updated_at: null, email: null });
      const mode = await testing.get();
      expect(mode).toMatchObject({ enabled: false, numbers: [] });
    });

    it('keeps only the entries that are really numbers', async () => {
      const { service: testing } = service({
        value: { enabled: true, numbers: [{ wa_number: '08123456789' }, { note: 'no number' }, 'garbage'] },
        updated_at: null, email: null,
      });
      await expect(testing.get()).resolves.toMatchObject({ numbers: [{ wa_number: '08123456789', note: '' }] });
    });
  });
});

describe('normaliseWaNumber', () => {
  it('turns every way of writing one Indonesian number into the same string', () => {
    for (const written of ['0812 3456 789', '+62 812-3456-789', '628123456789@s.whatsapp.net', '62-812-3456-789']) {
      expect(normaliseWaNumber(written)).toBe('628123456789');
    }
  });

  it('returns nothing for text that holds no digits', () => {
    expect(normaliseWaNumber('tanpa nomor')).toBe('');
    expect(normaliseWaNumber('')).toBe('');
  });
});
