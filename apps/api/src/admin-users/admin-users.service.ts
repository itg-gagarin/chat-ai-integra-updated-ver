import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { AuthPrincipal } from '../auth/auth-token.service';
import type { AdminDepartment } from '../auth/departments';
import { PasswordService } from '../auth/password.service';
import { DatabaseService } from '../database/database.service';
import { CATEGORY_CODE } from '../rules/category-list';

/**
 * Admin accounts, managed by a super admin (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 5).
 *
 * Every change runs in one transaction with its audit row, so an account never changes without
 * a record of who changed it. The super admins are locked for the length of a change that could
 * remove one, so two super admins disabling each other at the same moment cannot leave nobody
 * able to manage the system.
 */

export const ADMIN_ROLES = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST', 'VIEWER'] as const;
export const MIN_PASSWORD_LENGTH = 12;

const password = z.string()
  .min(MIN_PASSWORD_LENGTH, `Password minimal ${MIN_PASSWORD_LENGTH} karakter`)
  .max(256, 'Password maksimal 256 karakter');
const departments = z.array(z.string().regex(CATEGORY_CODE, 'Department tidak dikenal').refine((code) => code !== 'OTHERS', 'OTHERS bukan department'))
  .max(40)
  .refine((list) => new Set(list).size === list.length, 'Department tidak boleh dobel');
const displayName = z.string().trim().min(1, 'Nama wajib diisi').max(120);

export const CreateAdminUserSchema = z.object({
  email: z.string().trim().toLowerCase().email('Email tidak valid').max(254),
  display_name: displayName,
  role: z.enum(ADMIN_ROLES),
  departments: departments.default([]),
  password,
});
export const UpdateAdminUserSchema = z.object({
  display_name: displayName.optional(),
  role: z.enum(ADMIN_ROLES).optional(),
  departments: departments.optional(),
}).refine((patch) => Object.values(patch).some((value) => value !== undefined), 'Tidak ada yang diubah');
export const ResetPasswordSchema = z.object({ password });

export type CreateAdminUser = z.infer<typeof CreateAdminUserSchema>;
export type UpdateAdminUser = z.infer<typeof UpdateAdminUserSchema>;

/** What the dashboard and the audit log see of an account. Never the password hash. */
export interface AdminUserView {
  id: string;
  email: string;
  display_name: string;
  role: AuthPrincipal['role'];
  status: 'ACTIVE' | 'DISABLED';
  departments: AdminDepartment[];
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

const COLUMNS = 'id, email, display_name, role, status, departments, last_login_at, created_at, updated_at';
type AuditAction = 'CREATE' | 'UPDATE' | 'DISABLE' | 'ENABLE' | 'RESET_PASSWORD';
type Actor = Pick<AuthPrincipal, 'sub' | 'email'>;

const SUPER_ADMIN_UNSCOPED = 'Super admin selalu melihat semua department, jadi tidak bisa diberi department';
const DEPARTMENT_ADMIN_SCOPED = 'Choose at least one department for a department admin';
const LAST_SUPER_ADMIN = 'Harus tersisa minimal satu super admin aktif';

/** The trigger from migration 029 refuses a department that is not a category; said in words here. */
function departmentError(error: unknown): unknown {
  const failure = error as { code?: string; constraint?: string };
  return failure.code === '23514' && failure.constraint === 'admin_users_departments_check'
    ? new BadRequestException('Department tidak dikenal. Muat ulang halaman lalu pilih lagi.')
    : error;
}

@Injectable()
export class AdminUsersService {
  constructor(private readonly database: DatabaseService, private readonly passwords: PasswordService) {}

  async list(): Promise<AdminUserView[]> {
    const result = await this.database.query<AdminUserView>(`SELECT ${COLUMNS} FROM admin_users ORDER BY lower(email)`);
    return result.rows;
  }

  async create(input: CreateAdminUser, actor: Actor): Promise<AdminUserView> {
    if (input.role === 'SUPER_ADMIN' && input.departments.length) throw new BadRequestException(SUPER_ADMIN_UNSCOPED);
    if (input.role === 'DEPARTMENT_ADMIN' && !input.departments.length) throw new BadRequestException(DEPARTMENT_ADMIN_SCOPED);
    const hash = await this.passwords.hash(input.password);
    return this.database.transaction(async (client) => {
      const taken = new ConflictException(`Email ${input.email} sudah dipakai akun lain`);
      if ((await client.query('SELECT 1 FROM admin_users WHERE lower(email) = $1', [input.email])).rowCount) throw taken;
      let created: AdminUserView;
      try {
        created = (await client.query<AdminUserView>(
          `INSERT INTO admin_users(email, display_name, password_hash, role, departments)
           VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
          [input.email, input.display_name, hash, input.role, input.departments],
        )).rows[0]!;
      } catch (error) {
        // Two creates for the same email at once: the second meets migration 028's unique index.
        if ((error as { code?: string }).code === '23505') throw taken;
        throw departmentError(error);
      }
      await this.audit(client, actor, created.id, 'CREATE', null, created);
      return created;
    });
  }

  async update(id: string, patch: UpdateAdminUser, actor: Actor): Promise<AdminUserView> {
    return this.database.transaction(async (client) => {
      await this.lockSuperAdmins(client);
      const before = await this.load(client, id);
      const next = {
        display_name: patch.display_name ?? before.display_name,
        role: patch.role ?? before.role,
        // Promoting to super admin clears the departments unless the request names some, which
        // is then refused below: a super admin is never limited.
        departments: patch.departments ?? (patch.role === 'SUPER_ADMIN' ? [] : before.departments),
      };
      if (next.role === 'SUPER_ADMIN' && next.departments.length) throw new BadRequestException(SUPER_ADMIN_UNSCOPED);
      if (next.role === 'DEPARTMENT_ADMIN' && !next.departments.length) throw new BadRequestException(DEPARTMENT_ADMIN_SCOPED);
      if (id === actor.sub && next.role !== before.role) {
        throw new BadRequestException('Role akun sendiri tidak bisa diubah. Minta super admin lain.');
      }
      if (before.role === 'SUPER_ADMIN' && next.role !== 'SUPER_ADMIN' && before.status === 'ACTIVE') {
        await this.assertAnotherSuperAdmin(client, id);
      }
      const after = (await client.query<AdminUserView>(
        `UPDATE admin_users SET display_name = $2, role = $3, departments = $4, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
        [id, next.display_name, next.role, next.departments],
      ).catch((error: unknown) => { throw departmentError(error); })).rows[0]!;
      await this.audit(client, actor, id, 'UPDATE', before, after);
      return after;
    });
  }

  /** Takes effect on the account's next request: AdminGuard reads the status every time. */
  async disable(id: string, actor: Actor): Promise<AdminUserView> {
    if (id === actor.sub) throw new BadRequestException('Akun sendiri tidak bisa di-disable. Minta super admin lain.');
    return this.database.transaction(async (client) => {
      await this.lockSuperAdmins(client);
      const before = await this.load(client, id);
      if (before.status === 'DISABLED') return before;
      if (before.role === 'SUPER_ADMIN') await this.assertAnotherSuperAdmin(client, id);
      return this.setStatus(client, actor, before, 'DISABLED', 'DISABLE');
    });
  }

  async enable(id: string, actor: Actor): Promise<AdminUserView> {
    return this.database.transaction(async (client) => {
      const before = await this.load(client, id);
      if (before.status === 'ACTIVE') return before;
      return this.setStatus(client, actor, before, 'ACTIVE', 'ENABLE');
    });
  }

  /**
   * Sets a new password and ends the account's current sessions: AdminGuard refuses a token
   * issued before password_changed_at. A super admin resetting their own password is signed
   * out too, and signs in again with the new one.
   *
   * The time is this process's clock, the one that stamps `iat` on the tokens, not the
   * database's: were the database's clock a few seconds ahead, the new sign-in right after a
   * reset would look older than the reset and be refused.
   */
  async resetPassword(id: string, newPassword: string, actor: Actor): Promise<{ id: string; password_reset: true }> {
    const hash = await this.passwords.hash(newPassword);
    return this.database.transaction(async (client) => {
      await this.load(client, id);
      await client.query(
        'UPDATE admin_users SET password_hash = $2, password_changed_at = to_timestamp($3), updated_at = now() WHERE id = $1',
        [id, hash, Date.now() / 1000],
      );
      await this.audit(client, actor, id, 'RESET_PASSWORD', null, null);
      return { id, password_reset: true as const };
    });
  }

  private async setStatus(client: PoolClient, actor: Actor, before: AdminUserView, status: AdminUserView['status'], action: AuditAction) {
    const after = (await client.query<AdminUserView>(
      `UPDATE admin_users SET status = $2, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`, [before.id, status],
    )).rows[0]!;
    await this.audit(client, actor, before.id, action, before, after);
    return after;
  }

  /** Compared as text, so a malformed id is simply not found rather than a database error. */
  private async load(client: PoolClient, id: string): Promise<AdminUserView> {
    const row = (await client.query<AdminUserView>(`SELECT ${COLUMNS} FROM admin_users WHERE id::text = $1 FOR UPDATE`, [id])).rows[0];
    if (!row) throw new NotFoundException(`Admin user ${id} not found`);
    return row;
  }

  private async lockSuperAdmins(client: PoolClient): Promise<void> {
    await client.query(`SELECT id FROM admin_users WHERE role = 'SUPER_ADMIN' AND status = 'ACTIVE' ORDER BY id FOR UPDATE`);
  }

  private async assertAnotherSuperAdmin(client: PoolClient, id: string): Promise<void> {
    const others = await client.query(
      `SELECT 1 FROM admin_users WHERE role = 'SUPER_ADMIN' AND status = 'ACTIVE' AND id <> $1 LIMIT 1`, [id],
    );
    if (!others.rowCount) throw new ConflictException(LAST_SUPER_ADMIN);
  }

  private async audit(client: PoolClient, actor: Actor, targetId: string, action: AuditAction, before: AdminUserView | null, after: AdminUserView | null) {
    await client.query(
      `INSERT INTO admin_user_audit(actor_id, actor_email, target_id, action, before, after) VALUES ($1, $2, $3, $4, $5, $6)`,
      [actor.sub, actor.email, targetId, action, before && JSON.stringify(before), after && JSON.stringify(after)],
    );
  }
}
