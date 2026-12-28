import { BadRequestException, Injectable, Logger, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database/database.service';
import { AuthTokenService, type AuthPrincipal } from './auth-token.service';
import type { AdminDepartment } from './departments';
import { LoginThrottle } from './login-throttle';
import { PasswordService } from './password.service';

export const LoginSchema = z.object({ email: z.string().email(), password: z.string().min(1).max(256) });

/**
 * A token issued before the account's password was last set is refused, so a reset by a super
 * admin (Tahap 5) also ends the sessions signed in with the old password. `iat` is in whole
 * seconds, so a token must come from a later second than the reset: one from the same second
 * could be either side of it, and is refused. Signing in again a moment later works.
 */
const ISSUED_AFTER_PASSWORD = `(password_changed_at IS NULL OR $2::bigint > floor(extract(epoch FROM password_changed_at)))`;

interface AdminUserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  role: AuthPrincipal['role'];
  status: 'ACTIVE' | 'DISABLED';
  departments: AdminDepartment[];
  teams: string[];
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  constructor(
    private readonly database: DatabaseService,
    private readonly passwords: PasswordService,
    private readonly tokens: AuthTokenService,
    private readonly config: ConfigService,
    private readonly throttle: LoginThrottle,
  ) {}

  async onModuleInit() {
    const email = this.config.get<string>('ADMIN_EMAIL')?.toLowerCase();
    const password = this.config.get<string>('ADMIN_PASSWORD');
    if (!email || !password) { this.logger.warn('ADMIN_EMAIL/ADMIN_PASSWORD are not configured; no bootstrap admin created'); return; }
    const existing = await this.database.query('SELECT id FROM admin_users WHERE email=$1', [email]);
    if (!existing.rows[0]) {
      await this.database.query(`INSERT INTO admin_users(email,display_name,password_hash,role) VALUES($1,$2,$3,'SUPER_ADMIN')`, [email, this.config.get<string>('ADMIN_DISPLAY_NAME', 'Integra Administrator'), await this.passwords.hash(password)]);
      this.logger.warn(`Bootstrap admin created for ${email}; change the development password before shared deployment`);
    }
  }

  /**
   * `address` is the client's address, for the failed-attempt limit (LoginThrottle). A refused
   * format is not counted: it never reached a password.
   */
  async login(input: unknown, address?: string) {
    const parsed = LoginSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Format email atau password tidak valid');
    const credentials = parsed.data;
    const email = credentials.email.toLowerCase();
    this.throttle.assertAllowed(email, address);
    const result = await this.database.query<AdminUserRow>('SELECT id,email,display_name,password_hash,role,status,departments,teams FROM admin_users WHERE lower(email)=$1', [email]);
    const user = result.rows[0];
    if (!user || user.status !== 'ACTIVE' || !(await this.passwords.verify(credentials.password, user.password_hash))) {
      this.throttle.recordFailure(email, address);
      throw new UnauthorizedException('Email atau password salah');
    }
    this.throttle.recordSuccess(email);
    await this.database.query('UPDATE admin_users SET last_login_at=now(),updated_at=now() WHERE id=$1', [user.id]);
    const token = this.tokens.sign(user);
    return { ...token, user: this.publicUser(user) };
  }

  async getActiveUser(id: string, issuedAt: number) {
    const result = await this.database.query<AdminUserRow>(
      `SELECT id,email,display_name,password_hash,role,status,departments,teams FROM admin_users WHERE id::text = $1 AND status = 'ACTIVE' AND ${ISSUED_AFTER_PASSWORD}`,
      [id, issuedAt],
    );
    if (!result.rows[0]) throw new UnauthorizedException('User is disabled or no longer exists');
    return this.publicUser(result.rows[0]);
  }

  /**
   * The signed-in person as the database says they are now, for AdminGuard on every request
   * (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 1).
   *
   * The token only proves who signed in and when. Whether the account is still active, and its
   * role and departments, are read here, so disabling an account or changing its role takes
   * effect on the next request instead of when the token runs out (JWT_EXPIRES_IN_SECONDS).
   * Compared as text, so a malformed `sub` matches nothing instead of raising. A token issued
   * before the password was last reset is refused the same way (ISSUED_AFTER_PASSWORD).
   */
  async activePrincipal(claims: AuthPrincipal): Promise<AuthPrincipal> {
    const result = await this.database.query<Pick<AdminUserRow, 'email' | 'display_name' | 'role' | 'departments' | 'teams'>>(
      `SELECT email, display_name, role, departments, teams FROM admin_users WHERE id::text = $1 AND status = 'ACTIVE' AND ${ISSUED_AFTER_PASSWORD}`,
      [claims.sub, claims.iat],
    );
    const user = result.rows[0];
    if (!user) throw new UnauthorizedException('User is disabled or no longer exists');
    return { ...claims, email: user.email, name: user.display_name, role: user.role, departments: user.departments ?? [], teams: user.teams ?? [] };
  }

  private publicUser(user: AdminUserRow) {
    return { id: user.id, email: user.email, display_name: user.display_name, role: user.role, departments: user.departments ?? [], teams: user.teams ?? [] };
  }
}
