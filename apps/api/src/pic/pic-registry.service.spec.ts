import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { isUsableWaNumber, PicRegistryService } from './pic-registry.service';

// Synthetic but well-formed numbers — no real PIC number ever enters the repository.
const PRIMARY = '+628000000001';
const STANDBY = '+628000000002';
// The template values that ship in rule/pic.yaml, which must never be dialled.
const PLACEHOLDER = '+62XXXXXXXXXX';
const PLACEHOLDER_ALT = '+62YYYYYYYYYY';

const row = (patch: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111', category: 'SALES', routing_key: 'SALES', name: 'Sales PIC',
  wa_number: PRIMARY, priority: 10, active: true, ...patch,
});

const db = (rows: unknown[]) => ({ query: vi.fn().mockResolvedValue({ rows, rowCount: rows.length }) });
const failingDb = (error = new Error('connection refused')) => ({ query: vi.fn().mockRejectedValue(error) });

const rulesWith = (contacts: Record<string, unknown[]>) => ({
  getPolicy: vi.fn((kind: string) => (kind === 'PIC_REGISTRY' ? { pic: { contacts } } : undefined)),
});

const service = (database: unknown, rules?: unknown) => new PicRegistryService(database as never, rules as never);

describe('PicRegistryService', () => {
  describe('resolution from pic_contacts', () => {
    it('asks only for active rows of the desk, cheapest priority first', async () => {
      const database = db([row()]);
      await service(database).resolveChain('SALES');
      const [sql, values] = database.query.mock.calls[0]!;
      expect(sql).toMatch(/WHERE routing_key = \$1 AND active/);
      expect(sql).toMatch(/ORDER BY priority ASC/);
      expect(values).toEqual(['SALES']);
    });

    it('returns the whole chain and picks the cheapest priority as the destination', async () => {
      const database = db([
        row({ id: 'a', name: 'Sales PIC', priority: 10 }),
        row({ id: 'b', name: 'Sales PIC (standby)', wa_number: STANDBY, priority: 20 }),
      ]);
      const chain = await service(database).resolveChain('SALES');
      expect(chain.map((pic) => pic.name)).toEqual(['Sales PIC', 'Sales PIC (standby)']);
      expect((await service(database).resolve('SALES'))).toMatchObject({ id: 'a', wa_number: PRIMARY, source: 'database' });
    });

    it('falls through to the standby when the primary row is inactive', async () => {
      // An inactive PIC never reaches the chain: the SQL filters it, so the next priority leads.
      const database = db([row({ id: 'b', name: 'Sales PIC (standby)', wa_number: STANDBY, priority: 20 })]);
      const resolved = await service(database).resolve('SALES');
      expect(resolved).toMatchObject({ name: 'Sales PIC (standby)', wa_number: STANDBY });
    });
  });

  describe('fallback to rule/pic.yaml', () => {
    it('uses the rule registry when pic_contacts holds nothing for the category', async () => {
      const rules = rulesWith({ EXIM: [
        { name: 'Exim Dept', wa_number: PRIMARY, priority: 10, active: true },
        { name: 'Exim Dept (standby)', wa_number: STANDBY, priority: 20, active: false },
      ] });
      const chain = await service(db([]), rules).resolveChain('EXIM');
      expect(chain).toHaveLength(1);
      expect(chain[0]).toMatchObject({ name: 'Exim Dept', wa_number: PRIMARY, source: 'rule' });
      expect(chain[0]!.id).toBe(`rule:EXIM:${PRIMARY}`);
    });

    it('orders rule entries by priority as well', async () => {
      const rules = rulesWith({ SALES: [
        { name: 'Second', wa_number: STANDBY, priority: 20, active: true },
        { name: 'First', wa_number: PRIMARY, priority: 5, active: true },
      ] });
      const chain = await service(db([]), rules).resolveChain('SALES');
      expect(chain.map((pic) => pic.name)).toEqual(['First', 'Second']);
    });

    it('prefers the database over the rules when both have entries', async () => {
      const rules = rulesWith({ SALES: [{ name: 'From YAML', wa_number: STANDBY, priority: 1, active: true }] });
      const resolved = await service(db([row()]), rules).resolve('SALES');
      expect(resolved).toMatchObject({ name: 'Sales PIC', source: 'database' });
    });

    it('keeps resolving from the rules when the database lookup throws', async () => {
      const rules = rulesWith({ HR: [{ name: 'HR PIC', wa_number: PRIMARY, priority: 10, active: true }] });
      const resolved = await service(failingDb(), rules).resolve('HR');
      expect(resolved).toMatchObject({ name: 'HR PIC', source: 'rule' });
    });
  });

  describe('no PIC at all', () => {
    it('returns null rather than throwing, so the caller can record the failure', async () => {
      expect(await service(db([])).resolve('JOB')).toBeNull();
      expect(await service(db([]), rulesWith({})).resolveChain('JOB')).toEqual([]);
    });
  });


  describe('placeholder numbers are treated as inactive', () => {
    it.each([
      ['the pic.yaml template', PLACEHOLDER],
      ['the standby template', PLACEHOLDER_ALT],
      ['a lowercase template', '+62xxxxxxxxxx'],
      ['a TBD marker', 'TBD'],
      ['too few digits', '+62812'],
      ['an empty string', ''],
    ] as const)('rejects %s', (_label, number) => {
      expect(isUsableWaNumber(number)).toBe(false);
    });

    it.each([PRIMARY, STANDBY, '628000000003', '+62 800 0000 004'])('accepts the well-formed number %s', (number) => {
      expect(isUsableWaNumber(number)).toBe(true);
    });

    it('drops a placeholder row from the database chain so the forward fails loudly', async () => {
      const chain = await service(db([row({ wa_number: PLACEHOLDER })])).resolveChain('SALES');
      expect(chain).toEqual([]);
      expect(await service(db([row({ wa_number: PLACEHOLDER })])).resolve('SALES')).toBeNull();
    });

    it('falls through to the next priority when only the primary is a placeholder', async () => {
      const database = db([
        row({ id: 'a', name: 'Sales PIC', wa_number: PLACEHOLDER, priority: 10 }),
        row({ id: 'b', name: 'Sales PIC (standby)', wa_number: STANDBY, priority: 20 }),
      ]);
      const resolved = await service(database).resolve('SALES');
      expect(resolved).toMatchObject({ id: 'b', wa_number: STANDBY });
    });

    it('drops placeholder entries coming from rule/pic.yaml too', async () => {
      const rules = rulesWith({ EXIM: [{ name: 'Exim Dept', wa_number: PLACEHOLDER, priority: 10, active: true }] });
      expect(await service(db([]), rules).resolveChain('EXIM')).toEqual([]);
    });

    it('still lists placeholder rows for the admin, flagged as unusable', async () => {
      const rows = [row({ wa_number: PLACEHOLDER }), row({ id: 'b', wa_number: PRIMARY })];
      const listed = await service(db(rows)).list();
      expect(listed.map((entry) => entry.usable)).toEqual([false, true]);
    });
  });

  describe('admin CRUD', () => {
    it('inserts a PIC with its priority and active flag', async () => {
      const database = db([{ id: 'new-1' }]);
      await service(database).create({ category: 'SALES', name: 'Sales PIC', wa_number: PRIMARY, email: 'sales@example.com', priority: 10, active: true });
      const [sql, values] = database.query.mock.calls[0]!;
      expect(sql).toContain('INSERT INTO pic_contacts');
      expect(values).toEqual(['SALES', 'SALES', 'Sales PIC', PRIMARY, 'sales@example.com', 'both', 10, true]);
    });

    it('stores the email when one is given', async () => {
      const database = db([{ id: 'new-1' }]);
      await service(database).create({ category: 'SALES', name: 'Sales PIC', wa_number: PRIMARY, email: 'sales@example.com' });
      expect(database.query.mock.calls[0]![1]).toEqual(['SALES', 'SALES', 'Sales PIC', PRIMARY, 'sales@example.com', 'both', 100, true]);
    });

    it('patches only the fields provided, and leaves the email alone when it is not one of them', async () => {
      const database = db([{ id: 'pic-1' }]);
      await service(database).update('pic-1', { active: false });
      expect(database.query.mock.calls[0]![1]).toEqual(['pic-1', null, null, null, null, false, false, null, null]);
    });

    it('replaces an email, but refuses to clear it: forwards reach the PIC by email', async () => {
      const database = db([{ id: 'pic-1' }]);
      await service(database).update('pic-1', { email: 'new@example.com' });
      const [sql, values] = database.query.mock.calls[0]!;
      expect(sql).toContain('email = CASE WHEN $7::boolean THEN $8 ELSE email END');
      expect(values).toEqual(['pic-1', null, null, null, null, null, true, 'new@example.com', null]);

      const clearing = db([{ id: 'pic-1' }]);
      await expect(service(clearing).update('pic-1', { email: null })).rejects.toThrow('Email PIC wajib diisi');
      await expect(service(clearing).update('pic-1', { email: '  ' })).rejects.toThrow('Email PIC wajib diisi');
      expect(clearing.query).not.toHaveBeenCalled();
    });

    it('refuses a new PIC without an email', async () => {
      const database = db([{ id: 'x' }]);
      await expect(service(database).create({ category: 'SALES', name: 'Sales PIC', wa_number: PRIMARY })).rejects.toThrow('Email PIC wajib diisi');
      expect(database.query).not.toHaveBeenCalled();
    });

    it('stores which contact details the customer is given', async () => {
      const database = db([{ id: 'new-1' }]);
      await service(database).create({ category: 'SALES', name: 'Sales PIC', wa_number: PRIMARY, email: 'sales@example.com', contact_share: 'email' });
      expect(database.query.mock.calls[0]![1]).toEqual(['SALES', 'SALES', 'Sales PIC', PRIMARY, 'sales@example.com', 'email', 100, true]);

      const updating = db([{ id: 'pic-1' }]);
      await service(updating).update('pic-1', { contact_share: 'whatsapp' });
      expect(updating.query.mock.calls[0]![0]).toContain('contact_share = COALESCE($9, contact_share)');
      expect(updating.query.mock.calls[0]![1]!.at(-1)).toBe('whatsapp');
    });

    it('refuses "email only" for an older PIC still without an email', async () => {
      // On update the database is the judge, since it alone knows the email already stored.
      const violation = Object.assign(new Error('check violation'), { code: '23514', constraint: 'pic_contacts_email_share_needs_email' });
      const updating = service({ query: vi.fn().mockRejectedValue(violation) }).update('pic-1', { contact_share: 'email' });
      await expect(updating).rejects.toThrow('"Email saja" butuh email PIC');
    });

    it('answers a number already on the desk with a 409 the form can show, not a 500', async () => {
      const database = { query: vi.fn().mockRejectedValue(Object.assign(new Error('duplicate key'), { code: '23505' })) };
      const attempt = service(database).create({ category: 'SALES', name: 'Sales PIC', wa_number: PRIMARY, email: 'sales@example.com' });
      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow('sudah terdaftar di tim tujuan yang sama');
    });

    it('reports a missing row on update and delete', async () => {
      expect(await service(db([])).update('missing', { name: 'x' })).toBeNull();
      expect(await service(db([])).remove('missing')).toBeNull();
    });
  });

  it('resolves every category in one pass', async () => {
    const resolved = await service(db([row()])).resolveAll();
    expect(Object.keys(resolved)).toEqual(['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM', 'OTHERS']);
  });
});
