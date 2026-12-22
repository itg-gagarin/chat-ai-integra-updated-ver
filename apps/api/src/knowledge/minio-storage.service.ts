import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Client } from 'minio';
import { Readable } from 'node:stream';

/** Node's connection-level failures. None of them mean the request was wrong. */
const UNREACHABLE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'EPIPE']);

/**
 * S3 codes that mean the deployment is wired up wrongly, not that this particular call was bad.
 *
 * They are separated from the rest because the remedy is completely different: nobody fixes a
 * rejected access key by retrying the upload. `NoSuchKey` is deliberately absent — a missing
 * object is a real answer about a real request, and the caller handles it.
 */
const MISCONFIGURED: Record<string, string> = {
  InvalidAccessKeyId: 'MINIO_ACCESS_KEY tidak dikenal oleh server penyimpanan',
  SignatureDoesNotMatch: 'MINIO_SECRET_KEY tidak cocok dengan access key-nya',
  AccessDenied: 'kredensial MinIO tidak punya izin untuk operasi ini',
  NoSuchBucket: 'bucket yang diminta tidak ada dan tidak bisa dibuat dengan kredensial ini',
};

@Injectable()
export class MinioStorageService {
  private client?: Client;
  private getClient(): Client {
    if (!process.env.MINIO_ENDPOINT || !process.env.MINIO_ACCESS_KEY || !process.env.MINIO_SECRET_KEY) {
      throw new ServiceUnavailableException('Penyimpanan MinIO belum dikonfigurasi di environment.');
    }
    return this.client ??= new Client({
      endPoint: process.env.MINIO_ENDPOINT,
      port: Number(process.env.MINIO_PORT ?? 443),
      useSSL: process.env.MINIO_USE_SSL !== 'false',
      accessKey: process.env.MINIO_ACCESS_KEY,
      secretKey: process.env.MINIO_SECRET_KEY,
      region: process.env.MINIO_REGION || undefined,
    });
  }

  async ensureBucket(bucket: string) {
    const client = this.getClient();
    const exists = await this.reachable('memeriksa bucket', () => client.bucketExists(bucket));
    if (!exists) await this.reachable('membuat bucket', () => client.makeBucket(bucket, process.env.MINIO_REGION || undefined));
  }
  async put(bucket: string, key: string, buffer: Buffer, mimeType: string) {
    await this.ensureBucket(bucket);
    return this.reachable('mengunggah berkas', () => this.getClient().putObject(bucket, key, buffer, buffer.length, { 'Content-Type': mimeType }));
  }
  get(bucket: string, key: string): Promise<Readable> { return this.reachable('membaca berkas', () => this.getClient().getObject(bucket, key)); }
  signedGetUrl(bucket: string, key: string, expires = 900) { return this.reachable('membuat tautan unduh', () => this.getClient().presignedGetObject(bucket, key, expires)); }
  remove(bucket: string, key: string) { return this.reachable('menghapus berkas', () => this.getClient().removeObject(bucket, key)); }

  /**
   * Turns "the storage host is not answering" into an answer a person can act on.
   *
   * MinIO runs outside this compose project, so the ordinary way for it to fail is to be switched
   * off — and until now that surfaced as a bare `AggregateError [ECONNREFUSED]` with a Node stack
   * trace, logged by the global exception handler and shown in the dashboard as a 500. Nothing in
   * it said "storage", nothing said which host, and an AggregateError's own `message` is the empty
   * string, so even our own log lines came out ending in a colon with nothing after it.
   *
   * A refused connection is not a bad request and not a bug in the caller, so it becomes a 503
   * naming the operation and the address. Everything else — a missing key, a permissions error —
   * is passed through untouched, because those genuinely are about the request.
   */
  private async reachable<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      const code = (error as { code?: string }).code ?? '';
      const nested = (error as { errors?: Array<{ code?: string }> }).errors ?? [];
      const address = `${process.env.MINIO_ENDPOINT}:${process.env.MINIO_PORT ?? 443}`;

      if (UNREACHABLE.has(code) || nested.some((cause) => UNREACHABLE.has(cause.code ?? ''))) {
        throw new ServiceUnavailableException(
          `Penyimpanan MinIO tidak bisa dihubungi di ${address} saat ${operation}. Pastikan layanannya berjalan, lalu coba lagi.`,
        );
      }
      // Reached the server and was turned away. Retrying will not help, and saying so saves
      // someone from restarting a service that is running perfectly well.
      const misconfigured = MISCONFIGURED[code];
      if (misconfigured) {
        throw new ServiceUnavailableException(
          `Penyimpanan MinIO di ${address} menolak permintaan saat ${operation}: ${misconfigured}. `
          + 'Perbaiki konfigurasinya — mencoba lagi tidak akan menolong.',
        );
      }
      throw error;
    }
  }
}
