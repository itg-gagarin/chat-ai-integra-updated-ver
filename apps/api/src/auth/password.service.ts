import { Injectable } from '@nestjs/common';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const deriveKey = promisify(scrypt);

@Injectable()
export class PasswordService {
  async hash(password: string): Promise<string> {
    const salt = randomBytes(16).toString('base64url');
    const hash = await deriveKey(password, salt, 64) as Buffer;
    return `scrypt$${salt}$${hash.toString('base64url')}`;
  }

  async verify(password: string, encoded: string): Promise<boolean> {
    const [algorithm, salt, expected] = encoded.split('$');
    if (algorithm !== 'scrypt' || !salt || !expected) return false;
    const expectedBuffer = Buffer.from(expected, 'base64url');
    const actual = await deriveKey(password, salt, expectedBuffer.length) as Buffer;
    return actual.length === expectedBuffer.length && timingSafeEqual(actual, expectedBuffer);
  }
}
