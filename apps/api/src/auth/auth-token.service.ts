import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AdminDepartment } from './departments';

export interface AuthPrincipal {
  sub: string;
  email: string;
  name: string;
  role: 'SUPER_ADMIN' | 'DEPARTMENT_ADMIN' | 'RULE_EDITOR' | 'KNOWLEDGE_EDITOR' | 'ANALYST' | 'VIEWER';
  /**
   * Not in the token. AdminGuard reads it, with the role, from `admin_users` on every request, so
   * a change takes effect at once. Absent only on claims that have not passed AdminGuard.
   */
  departments?: readonly AdminDepartment[];
  /** Read with `departments`, and narrows them: see DataScope. */
  teams?: readonly string[];
  /** How the person signed in. Absent on tokens from before Google sign-in: a password. */
  amr?: 'password' | 'google';
  iat: number;
  exp: number;
  iss: 'integra-ai';
  aud: 'integra-dashboard';
}

@Injectable()
export class AuthTokenService {
  constructor(private readonly config: ConfigService) {}
  sign(user: { id: string; email: string; display_name: string; role: AuthPrincipal['role'] }, method: 'password' | 'google' = 'password'): { access_token: string; expires_in: number } {
    const now = Math.floor(Date.now() / 1000);
    const expiresIn = this.config.get<number>('JWT_EXPIRES_IN_SECONDS', 28800);
    const header = this.encode({ alg: 'HS256', typ: 'JWT' });
    const payload = this.encode({ sub: user.id, email: user.email, name: user.display_name, role: user.role, amr: method, iat: now, exp: now + expiresIn, iss: 'integra-ai', aud: 'integra-dashboard' });
    return { access_token: `${header}.${payload}.${this.signature(`${header}.${payload}`)}`, expires_in: expiresIn };
  }

  verify(token: string): AuthPrincipal {
    const parts = token.split('.');
    if (parts.length !== 3) throw new UnauthorizedException('Invalid access token');
    const unsigned = `${parts[0]}.${parts[1]}`;
    const actual = Buffer.from(parts[2]!, 'base64url');
    const expected = Buffer.from(this.signature(unsigned), 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new UnauthorizedException('Invalid access token');
    try {
      const principal = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as AuthPrincipal;
      const now = Math.floor(Date.now() / 1000);
      if (principal.exp <= now || principal.iss !== 'integra-ai' || principal.aud !== 'integra-dashboard' || !principal.sub || !principal.role) throw new Error('claims');
      return principal;
    } catch { throw new UnauthorizedException('Expired or invalid access token'); }
  }

  private encode(value: unknown) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
  private signature(value: string) { return createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET')).update(value).digest('base64url'); }
}
