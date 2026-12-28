import { BadRequestException, ForbiddenException, Injectable, Logger, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database/database.service';
import { AuthTokenService, type AuthPrincipal } from './auth-token.service';
import type { AdminDepartment } from './departments';
import { LoginThrottle } from './login-throttle';
import { PasswordService } from './password.service';

export const MIN_PASSWORD_LENGTH = 12;
/** A password a person chooses, or a super admin sets. */
export const passwordRule = z.string()
  .min(MIN_PASSWORD_LENGTH, `Password minimal ${MIN_PASSWORD_LENGTH} karakter`)
  .max(256, 'Password maksimal 256 karakter');
export const ChangePasswordSchema = z.object({ current_password: z.string().min(1).max(256), new_password: passwordRule });
/** In place of a hash: this login has no password and signs in with Google. */
export const NO_PASSWORD = '!';
const SIGN_IN_DAYS = 180;

export type SignInMethod = 'password' | 'google';
export type SignInOutcome = 'ok' | 'wrong_password' | 'not_listed' | 'disabled' | 'not_verified';
export interface SignInSource { address?: string; device?: string }
export interface SourceRequest { ip?: string; headers: Record<string, string | undefined> }
export const sourceOf = (request: SourceRequest): SignInSource => ({ address: request.ip, device: request.headers['user-agent'] });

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
  must_change_password: boolean;
}
const ACCOUNT = 'id,email,display_name,password_hash,role,status,departments,teams,must_change_password';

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
  async login(input: unknown, address?: string, source: SignInSource = { address }) {
    const parsed = LoginSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Format email atau password tidak valid');
    const credentials = parsed.data;
    const email = credentials.email.toLowerCase();
    this.throttle.assertAllowed(email, address);
    const result = await this.database.query<AdminUserRow>(`SELECT ${ACCOUNT} FROM admin_users WHERE lower(email)=$1`, [email]);
    const user = result.rows[0];
    if (!user || user.status !== 'ACTIVE' || !(await this.passwords.verify(credentials.password, user.password_hash))) {
      this.throttle.recordFailure(email, address);
      await this.record(email, 'password', !user ? 'not_listed' : user.status !== 'ACTIVE' ? 'disabled' : 'wrong_password', source);
      throw new UnauthorizedException('Email atau password salah');
    }
    this.throttle.recordSuccess(email);
    return this.session(user, 'password', source);
  }

  /** The active account under an address Google vouched for, or null. A refusal is recorded. */
  async listedForGoogle(email: string, source: SignInSource): Promise<string | null> {
    const user = (await this.database.query<Pick<AdminUserRow, 'id' | 'status'>>('SELECT id, status FROM admin_users WHERE lower(email) = $1', [email])).rows[0];
    if (user?.status === 'ACTIVE') return user.id;
    await this.record(email, 'google', user ? 'disabled' : 'not_listed', source);
    return null;
  }

  async loginWithGoogle(id: string, source: SignInSource) {
    const user = (await this.database.query<AdminUserRow>(`SELECT ${ACCOUNT} FROM admin_users WHERE id::text = $1 AND status = 'ACTIVE'`, [id])).rows[0];
    if (!user) throw new UnauthorizedException('User is disabled or no longer exists');
    return this.session(user, 'google', source);
  }

  private async session(user: AdminUserRow, method: SignInMethod, source: SignInSource) {
    await this.database.query('UPDATE admin_users SET last_login_at=now(),updated_at=now() WHERE id=$1', [user.id]);
    await this.record(user.email.toLowerCase(), method, 'ok', source);
    return { ...this.tokens.sign(user, method), user: this.publicUser(user, method) };
  }

  /**
   * A person's own new password. It ends their other sessions, so this one gets a new token, which
   * has to be from a later second than the change (ISSUED_AFTER_PASSWORD).
   */
  async changePassword(claims: AuthPrincipal, input: z.infer<typeof ChangePasswordSchema>) {
    const user = (await this.database.query<AdminUserRow>(
      `SELECT ${ACCOUNT} FROM admin_users WHERE id::text = $1 AND status = 'ACTIVE' AND ${ISSUED_AFTER_PASSWORD}`, [claims.sub, claims.iat])).rows[0];
    if (!user) throw new UnauthorizedException('User is disabled or no longer exists');
    if (user.password_hash === NO_PASSWORD) throw new BadRequestException('Akun ini masuk dengan Google dan tidak punya password.');
    const key = `change:${user.id}`;
    this.throttle.assertAllowed(key, undefined);
    if (!(await this.passwords.verify(input.current_password, user.password_hash))) {
      this.throttle.recordFailure(key, undefined);
      throw new BadRequestException('Password saat ini salah');
    }
    this.throttle.recordSuccess(key);
    if (input.new_password === input.current_password) throw new BadRequestException('Password baru harus berbeda dari yang sekarang');
    const hash = await this.passwords.hash(input.new_password);
    await this.database.transaction(async (client) => {
      await client.query('UPDATE admin_users SET password_hash = $2, must_change_password = false, password_changed_at = to_timestamp($3), updated_at = now() WHERE id = $1',
        [user.id, hash, Math.floor(Date.now() / 1000) - 1]);
      await client.query(`INSERT INTO admin_user_audit(actor_id, actor_email, target_id, action) VALUES ($1, $2, $1, 'CHANGE_PASSWORD')`, [user.id, user.email]);
    });
    const method = claims.amr ?? 'password';
    return { ...this.tokens.sign(user, method), user: this.publicUser({ ...user, must_change_password: false }, method) };
  }

  /** Never in the way of a sign-in: a failure to record is only logged. */
  async record(email: string, method: SignInMethod, outcome: SignInOutcome, source: SignInSource): Promise<void> {
    try {
      await this.database.query('INSERT INTO sign_in_events(email, method, outcome, address, device) VALUES ($1, $2, $3, $4, $5)',
        [email.slice(0, 254), method, outcome, source.address ?? null, source.device?.slice(0, 300) ?? null]);
      await this.database.query('DELETE FROM sign_in_events WHERE created_at < now() - make_interval(days => $1)', [SIGN_IN_DAYS]);
    } catch (error) {
      this.logger.warn(`Sign-in not recorded: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async getActiveUser(id: string, issuedAt: number, method?: SignInMethod) {
    const result = await this.database.query<AdminUserRow>(
      `SELECT ${ACCOUNT} FROM admin_users WHERE id::text = $1 AND status = 'ACTIVE' AND ${ISSUED_AFTER_PASSWORD}`,
      [id, issuedAt],
    );
    if (!result.rows[0]) throw new UnauthorizedException('User is disabled or no longer exists');
    return this.publicUser(result.rows[0], method);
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
    const result = await this.database.query<Pick<AdminUserRow, 'email' | 'display_name' | 'role' | 'departments' | 'teams' | 'must_change_password'>>(
      `SELECT email, display_name, role, departments, teams, must_change_password FROM admin_users WHERE id::text = $1 AND status = 'ACTIVE' AND ${ISSUED_AFTER_PASSWORD}`,
      [claims.sub, claims.iat],
    );
    const user = result.rows[0];
    if (!user) throw new UnauthorizedException('User is disabled or no longer exists');
    // A password somebody else set opens nothing but the form to replace it. Google proves the person itself.
    if (user.must_change_password && claims.amr !== 'google') {
      throw new ForbiddenException({ statusCode: 403, error: 'Forbidden', code: 'PASSWORD_CHANGE_REQUIRED', message: 'Ganti password awal dulu.' });
    }
    return { ...claims, email: user.email, name: user.display_name, role: user.role, departments: user.departments ?? [], teams: user.teams ?? [] };
  }

  private publicUser(user: AdminUserRow, method?: SignInMethod) {
    return { must_change_password: Boolean(user.must_change_password) && method !== 'google', has_password: user.password_hash !== NO_PASSWORD, id: user.id, email: user.email, display_name: user.display_name, role: user.role, departments: user.departments ?? [], teams: user.teams ?? [] };
  }
}
