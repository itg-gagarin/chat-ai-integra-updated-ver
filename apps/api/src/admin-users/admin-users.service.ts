import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ROUTING_KEY_PATTERN } from '@integra/shared';
import { z } from 'zod';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { MIN_PASSWORD_LENGTH, NO_PASSWORD, passwordRule as password, type SignInMethod, type SignInOutcome } from '../auth/auth.service';
import { googleClient } from '../auth/google-client';
import { teamsWithin, type AdminDepartment } from '../auth/departments';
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
export { MIN_PASSWORD_LENGTH };

const departments = z.array(z.string().regex(CATEGORY_CODE, 'Department tidak dikenal').refine((code) => code !== 'OTHERS', 'OTHERS bukan department'))
  .max(40)
  .refine((list) => new Set(list).size === list.length, 'Department tidak boleh dobel');
const teams = z.array(z.string().max(64).regex(ROUTING_KEY_PATTERN, 'Tim tidak dikenal')).max(100)
  .refine((list) => new Set(list).size === list.length, 'Tim tidak boleh dobel');
export const PIC_ACCESS = ['teams', 'departments'] as const;
export type PicAccess = (typeof PIC_ACCESS)[number];
const displayName = z.string().trim().min(1, 'Nama wajib diisi').max(120);

export const CreateAdminUserSchema = z.object({
  email: z.string().trim().toLowerCase().email('Email tidak valid').max(254),
  display_name: displayName,
  role: z.enum(ADMIN_ROLES),
  departments: departments.default([]),
  teams: teams.optional(),
  /** Left out: the person signs in with Google. */
  password: password.optional(),
});
export const UpdateAdminUserSchema = z.object({
  display_name: displayName.optional(),
  role: z.enum(ADMIN_ROLES).optional(),
  departments: departments.optional(),
  /** Departments or teams given by hand end an account's following of its PIC. */
  teams: teams.optional(),
  pic_access: z.enum(PIC_ACCESS).optional(),
}).refine((patch) => Object.values(patch).some((value) => value !== undefined), 'Tidak ada yang diubah');
/** A login for a PIC. `ids` are the rows of the person; the password is only for a new account. */
export const PicLoginSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(100).refine((ids) => new Set(ids).size === ids.length, 'ids must be different'),
  role: z.enum(['DEPARTMENT_ADMIN', 'ANALYST', 'VIEWER']),
  access: z.enum(PIC_ACCESS),
  password: password.optional(),
});
export type PicLogin = z.infer<typeof PicLoginSchema>;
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
  /** Narrows the departments: see DataScope. */
  teams: string[];
  /** How it follows its PIC's teams, or null when set by hand. */
  pic_access: PicAccess | null;
  /** False: signs in with Google only. */
  has_password: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

const COLUMNS = `id, email, display_name, role, status, departments, teams, pic_access, password_hash <> '${NO_PASSWORD}' AS has_password, last_login_at, created_at, updated_at`;
type AuditAction = 'CREATE' | 'UPDATE' | 'DISABLE' | 'ENABLE' | 'RESET_PASSWORD' | 'DELETE';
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

const PASSWORD_NEEDED = 'Isi password awal untuk akun baru.';

/** One line of the sign-in history. */
export interface SignIn { id: string; email: string; display_name: string | null; method: SignInMethod; outcome: SignInOutcome; address: string | null; device: string | null; created_at: string }

const PIC_ON_OTHERS_ONLY = 'PIC ini hanya di tim Umum / Lain-lain, yang tidak punya department. Tambahkan tim lain dulu, atau buat akun biasa.';

/** What the login of a PIC on these teams sees. */
function accessOf(rows: ReadonlyArray<{ category: string; routing_key: string }>, role: AdminUserView['role'], access: PicAccess) {
  const own = rows.filter((row) => row.category !== 'OTHERS');
  if (!own.length) throw new BadRequestException(PIC_ON_OTHERS_ONLY);
  return limits(role, [...new Set(own.map((row) => row.category))].sort(), access === 'teams' ? [...new Set(own.map((row) => row.routing_key))].sort() : []);
}

/** Departments and teams that fit together and the role. Teams of a department admin are dropped: it has whole departments. */
function limits(role: AdminUserView['role'], departmentList: AdminDepartment[], teamList: string[]) {
  if (role === 'SUPER_ADMIN' && departmentList.length) throw new BadRequestException(SUPER_ADMIN_UNSCOPED);
  if (role === 'DEPARTMENT_ADMIN' && !departmentList.length) throw new BadRequestException(DEPARTMENT_ADMIN_SCOPED);
  if (role === 'SUPER_ADMIN' || role === 'DEPARTMENT_ADMIN') return { departments: departmentList, teams: [] };
  const known = departmentList.flatMap((department) => teamsWithin(teamList, department));
  const stray = teamList.find((team) => !known.includes(team));
  if (stray) throw new BadRequestException(`Tim ${stray} bukan bagian dari department yang dipilih.`);
  return { departments: departmentList, teams: teamList };
}

@Injectable()
export class AdminUsersService {
  constructor(private readonly database: DatabaseService, private readonly passwords: PasswordService) {}

  async list(): Promise<AdminUserView[]> {
    const result = await this.database.query<AdminUserView>(`SELECT ${COLUMNS} FROM admin_users ORDER BY lower(email)`);
    return result.rows;
  }

  /** The latest sign-ins and refusals. The name is of the account that has the email now. */
  async signIns(): Promise<SignIn[]> {
    return (await this.database.query<SignIn>(
      `SELECT e.id, e.email, a.display_name, e.method, e.outcome, e.address, e.device, e.created_at
         FROM sign_in_events e LEFT JOIN admin_users a ON lower(a.email) = e.email ORDER BY e.created_at DESC, e.id DESC LIMIT 200`)).rows;
  }

  /** No password only where Google can stand in for it. */
  private async firstHash(value: string | undefined): Promise<string> {
    if (value) return this.passwords.hash(value);
    if (!googleClient()) throw new BadRequestException(PASSWORD_NEEDED);
    return NO_PASSWORD;
  }

  async create(input: CreateAdminUser, actor: Actor): Promise<AdminUserView> {
    const access = limits(input.role, input.departments, input.teams ?? []);
    const hash = await this.firstHash(input.password);
    return this.database.transaction((client) => this.insert(client, { ...input, ...access }, hash, null, actor));
  }

  private async insert(client: PoolClient, input: Pick<AdminUserView, 'email' | 'display_name' | 'role' | 'departments' | 'teams'>, hash: string, picAccess: PicAccess | null, actor: Actor) {
      const taken = new ConflictException(`Email ${input.email} sudah dipakai akun lain`);
      if ((await client.query('SELECT 1 FROM admin_users WHERE lower(email) = $1', [input.email])).rowCount) throw taken;
      let created: AdminUserView;
      try {
        created = (await client.query<AdminUserView>(
          `INSERT INTO admin_users(email, display_name, password_hash, role, departments, teams, pic_access, must_change_password)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $3 <> '${NO_PASSWORD}') RETURNING ${COLUMNS}`,
          [input.email, input.display_name, hash, input.role, input.departments, input.teams, picAccess],
        )).rows[0]!;
      } catch (error) {
        // Two creates for the same email at once: the second meets migration 028's unique index.
        if ((error as { code?: string }).code === '23505') throw taken;
        throw departmentError(error);
      }
      await this.audit(client, actor, created.id, 'CREATE', null, created);
      return created;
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
      // Set by hand, or a super admin, who sees everything: no longer following a PIC.
      const byHand = patch.departments !== undefined || patch.teams !== undefined || next.role === 'SUPER_ADMIN';
      const picAccess = byHand ? null : before.pic_access && (patch.pic_access ?? before.pic_access);
      if (patch.pic_access && !picAccess) throw new BadRequestException('Akun ini tidak terhubung ke PIC.');
      // A department taken away takes its teams with it.
      const access = picAccess ? await this.picLimits(client, id, next.role, picAccess)
        : limits(next.role, next.departments, patch.teams ?? before.teams.filter((team) => next.departments.some((department) => teamsWithin([team], department).length)));
      if (before.pic_access && !picAccess) await client.query('UPDATE pic_contacts SET login_id = NULL WHERE login_id = $1', [id]);
      if (id === actor.sub && next.role !== before.role) {
        throw new BadRequestException('Role akun sendiri tidak bisa diubah. Minta super admin lain.');
      }
      if (before.role === 'SUPER_ADMIN' && next.role !== 'SUPER_ADMIN' && before.status === 'ACTIVE') {
        await this.assertAnotherSuperAdmin(client, id);
      }
      const after = (await client.query<AdminUserView>(
        `UPDATE admin_users SET display_name = $2, role = $3, departments = $4, teams = $5, pic_access = $6, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
        [id, next.display_name, next.role, access.departments, access.teams, picAccess],
      ).catch((error: unknown) => { throw departmentError(error); })).rows[0]!;
      await this.audit(client, actor, id, 'UPDATE', before, after);
      return after;
    });
  }

  /**
   * The login of a PIC (migration 043): a new account under the PIC's email, or the one that already
   * has it. From then on it sees what the PIC receives, and follows when their teams change.
   */
  async linkPic(input: PicLogin, actor: Actor): Promise<AdminUserView> {
    return this.database.transaction(async (client) => {
      const rows = (await client.query<{ name: string; email: string | null; category: string; routing_key: string; login_id: string | null }>(
        'SELECT name, lower(trim(email)) AS email, category, routing_key, login_id FROM pic_contacts WHERE id = ANY($1::uuid[]) AND removed_at IS NULL FOR UPDATE', [input.ids])).rows;
      if (rows.length !== input.ids.length) throw new NotFoundException('PIC ini sudah berubah. Muat ulang halaman.');
      const email = rows.find((row) => row.email)?.email;
      if (!email) throw new BadRequestException('Isi email PIC dulu: email itu yang dipakai untuk masuk.');
      const access = accessOf(rows, input.role, input.access);
      const found = (await client.query<{ id: string }>('SELECT id FROM admin_users WHERE lower(email) = $1', [email])).rows[0];
      let account: AdminUserView;
      if (!found) {
        const hash = await this.firstHash(input.password);
        account = await this.insert(client, { email, display_name: rows[0]!.name, role: input.role, ...access }, hash, input.access, actor);
      } else {
        const before = await this.load(client, found.id);
        if (before.role === 'SUPER_ADMIN') throw new BadRequestException('Email ini milik super admin, yang sudah melihat semua department.');
        const other = await client.query('SELECT 1 FROM pic_contacts WHERE login_id = $1 AND removed_at IS NULL AND NOT id = ANY($2::uuid[]) LIMIT 1', [found.id, input.ids]);
        if (other.rowCount) throw new ConflictException(`Akun ${email} sudah dipakai PIC lain. Satu akun untuk satu orang.`);
        account = await this.setLimits(client, before, input.role, access, input.access, actor);
      }
      await client.query('UPDATE pic_contacts SET login_id = $2, updated_at = now() WHERE id = ANY($1::uuid[])', [input.ids, account.id]);
      return account;
    });
  }

  /**
   * Called in the transaction that changed a PIC's teams. Without a team left the login is disabled
   * rather than emptied: no departments would mean every department.
   */
  async followPic(client: PoolClient, id: string, actor: Actor): Promise<void> {
    const before = await this.load(client, id);
    if (!before.pic_access) return;
    const rows = await this.picTeams(client, id);
    if (rows.length) {
      await this.setLimits(client, before, before.role, accessOf(rows, before.role, before.pic_access), before.pic_access, actor);
      return;
    }
    if (id === actor.sub) throw new BadRequestException('Ini akun Anda sendiri, dan akan kehilangan semua aksesnya. Minta super admin.');
    const after = (await client.query<AdminUserView>(
      `UPDATE admin_users SET status = 'DISABLED', pic_access = NULL, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`, [id])).rows[0]!;
    await this.audit(client, actor, id, 'DISABLE', before, after);
  }

  /** The teams of a login's PIC that a department has; OTHERS is in none. */
  private async picTeams(client: PoolClient, id: string) {
    return (await client.query<{ category: string; routing_key: string }>(
      `SELECT category, routing_key FROM pic_contacts WHERE login_id = $1 AND removed_at IS NULL AND category <> 'OTHERS'`, [id])).rows;
  }

  private async picLimits(client: PoolClient, id: string, role: AdminUserView['role'], access: PicAccess) {
    return accessOf(await this.picTeams(client, id), role, access);
  }

  private async setLimits(client: PoolClient, before: AdminUserView, role: AdminUserView['role'], access: { departments: string[]; teams: string[] }, picAccess: PicAccess, actor: Actor) {
    if (before.id === actor.sub && role !== before.role) throw new BadRequestException('Role akun sendiri tidak bisa diubah. Minta super admin lain.');
    const same = (left: string[], right: string[]) => [...left].sort().join() === [...right].sort().join();
    if (before.role === role && before.pic_access === picAccess && same(before.departments, access.departments) && same(before.teams, access.teams)) return before;
    const after = (await client.query<AdminUserView>(
      `UPDATE admin_users SET role = $2, departments = $3, teams = $4, pic_access = $5, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
      [before.id, role, access.departments, access.teams, picAccess],
    ).catch((error: unknown) => { throw departmentError(error); })).rows[0]!;
    await this.audit(client, actor, before.id, 'UPDATE', before, after);
    return after;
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

  /**
   * For good. What the account did stays, under its email where that was recorded, and so does the
   * PIC it belonged to, who can be given a login again. Its open sessions end with the next request.
   */
  async remove(id: string, actor: Actor): Promise<{ id: string }> {
    if (id === actor.sub) throw new BadRequestException('Akun sendiri tidak bisa dihapus. Minta super admin lain.');
    return this.database.transaction(async (client) => {
      await this.lockSuperAdmins(client);
      const before = await this.load(client, id);
      if (before.role === 'SUPER_ADMIN') await this.assertAnotherSuperAdmin(client, id);
      await client.query('DELETE FROM admin_users WHERE id = $1', [before.id]);
      await this.audit(client, actor, before.id, 'DELETE', before, null);
      return { id: before.id };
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
   * Set for someone else, it is only good for choosing their own at the next sign-in.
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
        'UPDATE admin_users SET password_hash = $2, password_changed_at = to_timestamp($3), must_change_password = $4, updated_at = now() WHERE id = $1',
        [id, hash, Date.now() / 1000, id !== actor.sub],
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
    const of = (view: AdminUserView | null) => view && JSON.stringify({ ...view, has_password: undefined });
    await client.query(
      `INSERT INTO admin_user_audit(actor_id, actor_email, target_id, action, before, after) VALUES ($1, $2, $3, $4, $5, $6)`,
      [actor.sub, actor.email, targetId, action, of(before), of(after)],
    );
  }
}
