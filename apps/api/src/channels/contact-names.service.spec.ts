import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContactNamesService, customerName } from './contact-names.service';
import { resetGatewayReads } from './gateway-reads';

const answer = (status: number, body: unknown = {}) => ({ status, ok: status < 400, json: async () => body });

describe('customer names from the gateway', () => {
  const fetchMock = vi.fn();
  const setup = (contacts: Array<{ id: string; external_id: string }>) => {
    const updates: unknown[][] = [];
    const query = vi.fn(async (sql: string, values: unknown[] = []) => {
      if (sql.startsWith('SELECT')) return { rows: contacts.map((contact) => ({ ...contact })) };
      updates.push(values);
      return { rows: [] };
    });
    return { service: new ContactNamesService({ query } as never), updates, query };
  };

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('WA_GATEWAY_BASE_URL', 'https://gateway.test/api/v1/');
    vi.stubEnv('WA_GATEWAY_SERVICE_TOKEN', 'token');
    fetchMock.mockReset();
    resetGatewayReads();
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('reads the name of each contact without one', async () => {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('01') ? answer(200, { success: true, data: { name: ' Budi  Contoh ' } }) : answer(404)));
    const { service, updates } = setup([{ id: 'a', external_id: '628000000001' }, { id: 'b', external_id: '628000000002' }]);
    expect(await service.run()).toEqual({ named: 1, without: 1 });
    expect(fetchMock).toHaveBeenCalledWith('https://gateway.test/api/v1/public/customers/628000000001', expect.objectContaining({ headers: { Authorization: 'Bearer token' }, redirect: 'error' }));
    expect(updates).toEqual(expect.arrayContaining([['a', 'Budi Contoh'], ['b', null]]));
  });

  it('stops when the gateway is down and marks nobody as checked', async () => {
    fetchMock.mockResolvedValue(answer(503));
    const { service, updates } = setup(Array.from({ length: 20 }, (_, index) => ({ id: String(index), external_id: `6280000000${index}` })));
    expect(await service.run()).toEqual({ named: 0, without: 0 });
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(5);
    expect(updates).toEqual([]);
  });

  it('leaves a refused key alone for an hour', async () => {
    fetchMock.mockResolvedValue(answer(403));
    const { service } = setup([{ id: 'a', external_id: '628000000001' }]);
    await service.run();
    await service.run();
    await service.lookup('a', '628000000001');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never throws for a message that just arrived, and asks nothing without a gateway', async () => {
    fetchMock.mockRejectedValue(new Error('network'));
    const { service } = setup([]);
    await expect(service.lookup('a', '628000000001')).resolves.toBeUndefined();
    vi.stubEnv('WA_GATEWAY_BASE_URL', '');
    await service.lookup('a', '628000000001');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('takes no number for a name', () => {
    expect(customerName('+62 800-0000-0001')).toBeNull();
    expect(customerName('')).toBeNull();
    expect(customerName(null)).toBeNull();
    expect(customerName('Toko\nContoh 2')).toBe('Toko Contoh 2');
  });
});
