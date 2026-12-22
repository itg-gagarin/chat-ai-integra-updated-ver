import { ServiceUnavailableException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MinioStorageService } from './minio-storage.service';

/**
 * What an operator sees when the object store is switched off.
 *
 * MinIO runs outside this compose project, so being switched off is its ordinary failure mode, not
 * an exotic one. It surfaced as a bare `AggregateError [ECONNREFUSED]` with a Node stack trace and
 * a 500 — no mention of storage, no address, and because an AggregateError's own message is the
 * empty string, our own log line ended in a colon with nothing after it. These tests pin the
 * translation and, just as importantly, pin what must NOT be translated.
 */
describe('MinioStorageService connection failures', () => {
  const ENV = { ...process.env };
  beforeEach(() => {
    process.env.MINIO_ENDPOINT = 'host.docker.internal';
    process.env.MINIO_PORT = '9000';
    process.env.MINIO_USE_SSL = 'false';
    process.env.MINIO_ACCESS_KEY = 'key';
    process.env.MINIO_SECRET_KEY = 'secret';
  });
  afterEach(() => { process.env = { ...ENV }; });

  /** Replaces the lazily built client so no socket is ever opened. */
  const withClient = (client: Record<string, unknown>) => {
    const service = new MinioStorageService();
    (service as unknown as { client: unknown }).client = client;
    return service;
  };

  /** The shape Node actually throws for a host that refused on both IPv4 and IPv6. */
  const refused = () => Object.assign(new AggregateError([
    Object.assign(new Error('connect ECONNREFUSED 192.168.65.254:9000'), { code: 'ECONNREFUSED' }),
    Object.assign(new Error('connect ENETUNREACH fdc4:f303:9324::254:9000'), { code: 'ENETUNREACH' }),
  ]), { code: 'ECONNREFUSED' });

  it('names the storage, the address and the operation instead of leaking a socket error', async () => {
    const service = withClient({ bucketExists: vi.fn().mockRejectedValue(refused()) });

    await expect(service.put('ai-rag', 'k', Buffer.from('x'), 'text/plain'))
      .rejects.toThrow(ServiceUnavailableException);
    // The three things the person needs: what failed, where, and that retrying is the right move.
    await expect(service.put('ai-rag', 'k', Buffer.from('x'), 'text/plain'))
      .rejects.toThrow(/MinIO tidak bisa dihubungi di host\.docker\.internal:9000 saat memeriksa bucket.*coba lagi/s);
  });

  it('reports the operation that actually failed, not a generic one', async () => {
    const remove = withClient({ removeObject: vi.fn().mockRejectedValue(refused()) });
    await expect(remove.remove('ai-rag', 'k')).rejects.toThrow(/saat menghapus berkas/);

    const read = withClient({ getObject: vi.fn().mockRejectedValue(refused()) });
    await expect(read.get('ai-rag', 'k')).rejects.toThrow(/saat membaca berkas/);

    const link = withClient({ presignedGetObject: vi.fn().mockRejectedValue(refused()) });
    await expect(link.signedGetUrl('ai-rag', 'k')).rejects.toThrow(/saat membuat tautan unduh/);
  });

  it.each([
    ['InvalidAccessKeyId', 'The Access Key Id you provided does not exist in our records.', /MINIO_ACCESS_KEY tidak dikenal/],
    ['SignatureDoesNotMatch', 'The request signature we calculated does not match.', /MINIO_SECRET_KEY tidak cocok/],
    ['AccessDenied', 'Access Denied.', /tidak punya izin/],
    ['NoSuchBucket', 'The specified bucket does not exist.', /bucket yang diminta tidak ada/],
  ])('says %s is a configuration problem, and that retrying will not help', async (code, message, expected) => {
    // This is the error the live stack produced once MinIO was running again: the server answered,
    // it just did not recognise the key. It used to reach the dashboard as a bare 500.
    const service = withClient({ bucketExists: vi.fn().mockRejectedValue(Object.assign(new Error(message), { code })) });

    await expect(service.put('ai-rag', 'k', Buffer.from('x'), 'text/plain')).rejects.toThrow(expected);
    await expect(service.put('ai-rag', 'k', Buffer.from('x'), 'text/plain'))
      .rejects.toThrow(/mencoba lagi tidak akan menolong/);
  });

  it('passes a genuine request error straight through rather than blaming the network', async () => {
    // A missing key or a permissions refusal is about the request. Dressing those up as "storage
    // unreachable" would send someone to restart a service that was working fine.
    const notFound = Object.assign(new Error('The specified key does not exist.'), { code: 'NoSuchKey' });
    const service = withClient({ getObject: vi.fn().mockRejectedValue(notFound) });

    await expect(service.get('ai-rag', 'missing')).rejects.toThrow('The specified key does not exist.');
    await expect(service.get('ai-rag', 'missing')).rejects.not.toThrow(ServiceUnavailableException);
  });

  it('says the configuration is missing rather than dialling an undefined host', async () => {
    delete process.env.MINIO_ACCESS_KEY;
    // A rejection rather than a synchronous throw: every one of these methods is awaited by its
    // caller, so routing the config check through the same async path keeps one failure shape.
    await expect(new MinioStorageService().get('ai-rag', 'k')).rejects.toThrow(/belum dikonfigurasi/);
  });
});
