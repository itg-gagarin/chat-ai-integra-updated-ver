import { describe, expect, it } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { AuthTokenService } from './auth-token.service';
import { PasswordService } from './password.service';

describe('admin authentication primitives', () => {
  it('hashes and verifies passwords without storing plaintext', async () => {
    const passwords = new PasswordService();
    const hash = await passwords.hash('correct-horse-battery');
    expect(hash).not.toContain('correct-horse-battery');
    expect(await passwords.verify('correct-horse-battery', hash)).toBe(true);
    expect(await passwords.verify('wrong-password', hash)).toBe(false);
  });

  it('signs and verifies an expiring dashboard JWT', () => {
    const service = new AuthTokenService(new ConfigService({ JWT_SECRET: 'unit-test-secret-at-least-16', JWT_EXPIRES_IN_SECONDS: 3600 }));
    const signed = service.sign({ id: 'user-1', email: 'admin@example.com', display_name: 'Admin', role: 'SUPER_ADMIN' });
    const principal = service.verify(signed.access_token);
    expect(principal.sub).toBe('user-1');
    expect(principal.role).toBe('SUPER_ADMIN');
  });

  it('rejects a modified JWT', () => {
    const service = new AuthTokenService(new ConfigService({ JWT_SECRET: 'unit-test-secret-at-least-16' }));
    const signed = service.sign({ id: 'user-1', email: 'admin@example.com', display_name: 'Admin', role: 'SUPER_ADMIN' });
    const [header, payload, signature] = signed.access_token.split('.');
    const mutationIndex = Math.floor(signature.length / 2);
    const replacement = signature[mutationIndex] === 'a' ? 'b' : 'a';
    const modifiedSignature = `${signature.slice(0, mutationIndex)}${replacement}${signature.slice(mutationIndex + 1)}`;
    expect(() => service.verify(`${header}.${payload}.${modifiedSignature}`)).toThrow();
  });
});
