import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GatewayClientService } from './gateway-client.service';

const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

describe('GatewayClientService', () => {
  beforeEach(() => {
    vi.stubEnv('WA_GATEWAY_BASE_URL', 'http://host.docker.internal:4000/api/v1/');
    vi.stubEnv('WA_GATEWAY_SERVICE_TOKEN', 'test-service-token');
    vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', 'wa-phone-number-1');
    // Retries back off with real timers; keep the suite fast.
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0 as never; }) as never);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const send = (key = 'outbound-1') => new GatewayClientService().send({
    to: '6281234567890@s.whatsapp.net',
    type: 'text',
    text: 'Test message',
  }, key);

  it('sends the public WhatsApp message contract using the service bearer token', async () => {
    const responseBody = {
      success: true,
      data: {
        message_id: 'outgoing-1', customer_id: 'customer-1', customer_created: false,
        whatsapp_phone_number_id: 'wa-phone-number-1', status: 'sent', channel: 'whatsapp',
        timestamp: '2026-09-07T07:12:47.936Z',
      },
    };
    const fetchMock = vi.fn().mockResolvedValue(json(201, responseBody));
    vi.stubGlobal('fetch', fetchMock);

    await expect(send()).resolves.toEqual({ status: 201, body: responseBody });
    expect(fetchMock).toHaveBeenCalledWith('http://host.docker.internal:4000/api/v1/public/messages/send', expect.objectContaining({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-service-token',
        'Idempotency-Key': 'outbound-1',
      },
      body: JSON.stringify({
        phone_number: '6281234567890',
        channel: 'whatsapp',
        message_type: 'text',
        content: 'Test message',
        whatsapp_phone_number_id: 'wa-phone-number-1',
      }),
    }));
  });

  it('does not retry a 401: a rejected token is the gateway final answer', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(401, { message: 'invalid bearer token' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(send()).rejects.toThrow(/rejected request with 401/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('names the status in the error so a bad token is not mistaken for an outage', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(401, { message: 'invalid bearer token' })));

    await expect(send()).rejects.toThrow('WA Gateway rejected request with 401: invalid bearer token');
  });

  it.each([400, 403, 404, 422])('does not retry a non-retryable %i', async (status) => {
    const fetchMock = vi.fn().mockResolvedValue(json(status));
    vi.stubGlobal('fetch', fetchMock);

    await expect(send()).rejects.toThrow(new RegExp(`rejected request with ${status}`));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([408, 429, 500, 502, 503, 504])('retries a transient %i up to three attempts', async (status) => {
    const fetchMock = vi.fn().mockResolvedValue(json(status));
    vi.stubGlobal('fetch', fetchMock);

    await expect(send()).rejects.toThrow('WA Gateway unavailable after retries');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries a transient failure and returns the later success', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(503))
      .mockResolvedValueOnce(json(201, { success: true, data: { message_id: 'outgoing-2' } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(send()).resolves.toEqual({ status: 201, body: { success: true, data: { message_id: 'outgoing-2' } } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a network error, which carries no status', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(send()).rejects.toThrow('WA Gateway unavailable after retries');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not mark a 2xx response as sent unless the public API confirms a message id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(200, { success: false, data: null }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(send()).rejects.toThrow('WA Gateway unavailable after retries');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('refuses a payload type the installed gateway has never proven', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(new GatewayClientService().send({
      to: '6281234567890@s.whatsapp.net',
      type: 'contact',
      text: 'Exim PIC',
    }, 'contact-1')).rejects.toThrow(/type 'contact' is not implemented/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires the public WhatsApp phone number id before sending', async () => {
    vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(send()).rejects.toThrow('WHATSAPP_PHONE_NUMBER_ID is not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires the service bearer token before sending', async () => {
    vi.stubEnv('WA_GATEWAY_SERVICE_TOKEN', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(send()).rejects.toThrow('WA_GATEWAY_SERVICE_TOKEN is not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
