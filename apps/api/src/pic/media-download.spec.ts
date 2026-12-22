import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceTokenHosts, downloadMedia, mediaAllowedHosts, openableMediaUrl } from './media-download';

/**
 * INBOUND-MEDIA-PLAN §2.2. A media URL arrives inside a webhook, so it decides nothing by itself:
 * the allowlist says what may be fetched, and DEVICE_TOKEN goes only to the device gateway.
 * Every download here is a mocked fetch; nothing leaves the test.
 */

const ENV = {
  MEDIA_URL_ALLOWED_HOSTS: '',
  WA_GATEWAY_BASE_URL: 'https://chat.api.co.id/api/v1',
  FORWARD_WA_URL: 'https://device.gateway.test/send',
  DEVICE_TOKEN: 'test-device-token',
};
const LIMIT = 18 * 1024 * 1024;
const download = (url: string, env: Record<string, string> = ENV, limit = LIMIT) => downloadMedia(url, { limit, timeoutMs: 5_000, env });

const ok = (body: BodyInit | null = new Uint8Array([1, 2, 3]), headers: Record<string, string> = {}) => new Response(body, { status: 200, headers });
const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });
const headersOf = (fetchMock: ReturnType<typeof vi.fn>, call = 0) => (fetchMock.mock.calls[call]![1] as RequestInit).headers as Record<string, string>;

afterEach(() => vi.unstubAllGlobals());

describe('which hosts media may come from', () => {
  it('defaults to the public gateway plus the two configured gateways', () => {
    expect([...mediaAllowedHosts(ENV)].sort()).toEqual(['chat.api.co.id', 'device.gateway.test']);
    expect([...mediaAllowedHosts({ ...ENV, WA_GATEWAY_BASE_URL: 'https://gw.example.test/api', FORWARD_WA_URL: '' })].sort())
      .toEqual(['chat.api.co.id', 'gw.example.test']);
  });

  it('replaces the default entirely when MEDIA_URL_ALLOWED_HOSTS is set', () => {
    expect([...mediaAllowedHosts({ ...ENV, MEDIA_URL_ALLOWED_HOSTS: ' Media.Example.test , https://cdn.example.test/x ,' })].sort())
      .toEqual(['cdn.example.test', 'media.example.test']);
  });

  it('sends DEVICE_TOKEN only to the FORWARD_WA_URL host, never to the public gateway', () => {
    expect([...deviceTokenHosts(ENV)]).toEqual(['device.gateway.test']);
    expect([...deviceTokenHosts({ ...ENV, FORWARD_WA_URL: 'https://chat.api.co.id' })]).toEqual([]);
    expect([...deviceTokenHosts({ ...ENV, FORWARD_WA_URL: '' })]).toEqual([]);
  });
});

describe('downloadMedia', () => {
  it('downloads a public gateway link without any credential', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok(new Uint8Array([1, 2, 3]), { 'content-type': 'image/jpeg' }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await download('https://chat.api.co.id/uploads/media/abc.jpg');

    expect(result).toMatchObject({ ok: true, contentType: 'image/jpeg' });
    expect(result.ok && result.content).toHaveLength(3);
    expect(headersOf(fetchMock)).toEqual({});
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });
  });

  it('sends DEVICE_TOKEN to the device gateway that issued it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok());
    vi.stubGlobal('fetch', fetchMock);
    await download('https://device.gateway.test/media/abc');
    expect(headersOf(fetchMock)).toEqual({ Authorization: 'Bearer test-device-token' });
  });

  it('never sends DEVICE_TOKEN to an allowlisted host that did not issue it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok());
    vi.stubGlobal('fetch', fetchMock);
    await download('https://cdn.example.test/media/abc', { ...ENV, MEDIA_URL_ALLOWED_HOSTS: 'cdn.example.test,device.gateway.test' });
    expect(headersOf(fetchMock)).toEqual({});
  });

  it.each([
    ['a host off the list', 'https://evil.example.test/abc.jpg'],
    ['a look-alike host', 'https://chat.api.co.id.evil.example.test/abc.jpg'],
    ['plain http on an allowed host', 'http://chat.api.co.id/uploads/media/abc.jpg'],
    ['a file URL', 'file:///etc/passwd'],
    ['something that is not a URL', 'not a url'],
  ])('refuses %s without making any request', async (_label, url) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await download(url)).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a redirect to a host off the list, and never requests it', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(redirect('https://evil.example.test/steal'));
    vi.stubGlobal('fetch', fetchMock);
    expect(await download('https://chat.api.co.id/uploads/media/abc.jpg')).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refuses a redirect that downgrades to http', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(redirect('http://chat.api.co.id/uploads/media/abc.jpg', 301));
    vi.stubGlobal('fetch', fetchMock);
    expect(await download('https://chat.api.co.id/uploads/media/abc.jpg')).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('follows a redirect to an allowlisted host, deciding the token again for the new host', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(redirect('https://chat.api.co.id/uploads/media/abc.jpg'))
      .mockResolvedValueOnce(ok());
    vi.stubGlobal('fetch', fetchMock);

    const result = await download('https://device.gateway.test/media/abc');

    expect(result.ok).toBe(true);
    expect(fetchMock.mock.calls[1]![0]).toBe('https://chat.api.co.id/uploads/media/abc.jpg');
    expect(headersOf(fetchMock, 0)).toEqual({ Authorization: 'Bearer test-device-token' });
    // The token stays with the device gateway; it does not follow the redirect.
    expect(headersOf(fetchMock, 1)).toEqual({});
  });

  it('resolves a relative redirect against the host it came from', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(redirect('/uploads/media/moved.jpg')).mockResolvedValueOnce(ok());
    vi.stubGlobal('fetch', fetchMock);
    expect((await download('https://chat.api.co.id/uploads/media/abc.jpg')).ok).toBe(true);
    expect(fetchMock.mock.calls[1]![0]).toBe('https://chat.api.co.id/uploads/media/moved.jpg');
  });

  it('gives up after three redirects', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => redirect('https://chat.api.co.id/loop'));
    vi.stubGlobal('fetch', fetchMock);
    expect(await download('https://chat.api.co.id/loop')).toMatchObject({ ok: false, reason: 'failed' });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('refuses a file declared over 18 MB before reading it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok(new Uint8Array([1]), { 'content-length': String(LIMIT + 1) }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await download('https://chat.api.co.id/big.mp4')).toMatchObject({ ok: false, reason: 'too_large' });
  });

  it('stops reading a body that grows past 18 MB without declaring its size', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(1024 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 100) controller.close();
        else controller.enqueue(chunk);
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })));

    expect(await download('https://chat.api.co.id/endless.mp4')).toMatchObject({ ok: false, reason: 'too_large' });
    // 19 chunks of 1 MB is the first total over 18 MB; reading stopped there, not at 100.
    expect(pulled).toBeLessThan(25);
  });

  it('accepts a file of exactly the limit', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok(new Uint8Array(4))));
    expect((await download('https://chat.api.co.id/four.bin', ENV, 4)).ok).toBe(true);
  });

  it('reports an error status or a network failure without throwing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 403 })));
    expect(await download('https://chat.api.co.id/x.jpg')).toMatchObject({ ok: false, reason: 'failed', detail: 'media download returned 403' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNRESET')));
    expect(await download('https://chat.api.co.id/x.jpg')).toMatchObject({ ok: false, reason: 'failed', detail: 'ECONNRESET' });
  });
});

describe('openableMediaUrl (the dashboard "Open file" link)', () => {
  it('offers an allowlisted public https link', () => {
    expect(openableMediaUrl('https://chat.api.co.id/uploads/media/abc.jpg', ENV)).toBe('https://chat.api.co.id/uploads/media/abc.jpg');
  });

  it.each([
    ['a host off the list', 'https://evil.example.test/abc.jpg'],
    ['plain http', 'http://chat.api.co.id/uploads/media/abc.jpg'],
    ['a javascript link', 'javascript:alert(1)'],
    ['a link that only opens with DEVICE_TOKEN', 'https://device.gateway.test/media/abc'],
    ['no link', undefined],
  ])('withholds %s', (_label, value) => {
    expect(openableMediaUrl(value, ENV)).toBeNull();
  });
});
