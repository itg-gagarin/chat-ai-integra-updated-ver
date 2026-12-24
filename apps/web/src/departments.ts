import { t } from './i18n/t.ts';
/**
 * Departments on admin accounts (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 6). Plain helpers, no
 * React, so the Node tests can import them.
 *
 * The role says what an account may do; the departments say which customers' data it sees. An
 * empty list means every department, and a super admin always sees every department. The server
 * enforces all of this; these helpers only decide what the dashboard shows, so a stale copy can
 * hide a button but never grant one.
 */

export type AdminRole = 'SUPER_ADMIN' | 'DEPARTMENT_ADMIN' | 'RULE_EDITOR' | 'KNOWLEDGE_EDITOR' | 'ANALYST' | 'VIEWER';

/** The name people read for each role. ANALYST is the stored code of what the dashboard calls Staff. */
export const ROLE_LABEL: Record<AdminRole, string> = {
  SUPER_ADMIN: t('Super admin'),
  DEPARTMENT_ADMIN: t('Department admin'),
  RULE_EDITOR: t('Rule editor'),
  KNOWLEDGE_EDITOR: t('Knowledge editor'),
  ANALYST: t('Staff'),
  VIEWER: t('Viewer'),
};

/** The slice of the signed-in user these helpers read. `departments` is absent in an old session. */
export interface ScopedUser { role: AdminRole; departments?: readonly string[] }

/** The departments the account is limited to, or an empty list when it sees every department. */
export function limitOf(user: ScopedUser | null | undefined): string[] {
  if (!user || user.role === 'SUPER_ADMIN') return [];
  return [...(user.departments ?? [])];
}

/** True when the account sees only some departments. A department admin always does. */
export function isLimited(user: ScopedUser | null | undefined): boolean {
  return limitOf(user).length > 0 || user?.role === 'DEPARTMENT_ADMIN';
}

/** The pages that are not for every account. Overview, Conversations, Reporting and Knowledge are. */
export type RestrictedPage = 'playground' | 'rules' | 'labels' | 'department' | 'settings' | 'usage';

/**
 * Which menus an account has. Shared rules and settings are for accounts that can change them and
 * see every department; a department admin gets the page with its own department's settings instead.
 */
export function canOpen(user: ScopedUser | null | undefined, page: RestrictedPage): boolean {
  if (!user) return false;
  if (page === 'department') return user.role === 'DEPARTMENT_ADMIN';
  if (page === 'labels') return user.role === 'SUPER_ADMIN';
  // Every account may try the assistant: the simulation stores nothing and sends nothing.
  if (page === 'playground') return true;
  if (page === 'usage') return canSeeModelUsage(user);
  if (isLimited(user)) return false;
  return user.role === 'SUPER_ADMIN' || user.role === 'RULE_EDITOR';
}

/** The restricted page a path belongs to, or null when every account may open it. Settings holds the account tab, so it is not here. */
export function pageOf(pathname: string): RestrictedPage | null {
  const first = pathname.split('/')[1];
  return first === 'playground' || first === 'rules' || first === 'department' || first === 'usage' ? first : first === 'label-corrections' ? 'labels' : null;
}

/** Whether this account may add, change and remove PICs of a department (the server's rule). */
export function canManagePics(user: ScopedUser | null | undefined, department?: string): boolean {
  if (user?.role === 'SUPER_ADMIN') return true;
  return user?.role === 'DEPARTMENT_ADMIN' && (department === undefined || limitOf(user).includes(department));
}

/** "SALES", "SALES and EXIM", "SALES, HR and EXIM". Category codes stay as they are. */
export function departmentPhrase(departments: readonly string[]): string {
  if (departments.length <= 1) return departments[0] ?? '';
  return t('{0} and {1}', departments.slice(0, -1).join(', '), departments[departments.length - 1]);
}

/** What an account sees, for the shell and the Users table: "All departments" or "SALES, EXIM". */
export function scopeLabel(user: ScopedUser | null | undefined): string {
  const limit = limitOf(user);
  return limit.length ? limit.join(', ') : t('All departments');
}

/**
 * The tail of an empty-state sentence for a limited account, empty otherwise:
 * `No conversations yet${inScope(user)}` → "No conversations yet in SALES and EXIM".
 */
export function inScope(user: ScopedUser | null | undefined): string {
  const limit = limitOf(user);
  return limit.length ? t(' in {0}', departmentPhrase(limit)) : '';
}

/** Model usage (the LLM cost) is not split by department, so it is for unlimited accounts. */
export function canSeeModelUsage(user: ScopedUser | null | undefined): boolean {
  return Boolean(user) && !isLimited(user);
}

/**
 * The knowledge departments this account may give a document, in the order the form offers them.
 * An unlimited account may use any of them, GENERAL and none included; a limited one only its own.
 */
export function writableKnowledgeDepartments(user: ScopedUser | null | undefined, all: readonly string[]): string[] {
  const limit = limitOf(user);
  return isLimited(user) ? all.filter((department) => limit.includes(department)) : [...all];
}

/** Whether this account may change a document with this department (the server's rule). */
export function canWriteKnowledgeDocument(user: ScopedUser | null | undefined, department: string | null | undefined): boolean {
  const limit = limitOf(user);
  return !isLimited(user) || (Boolean(department) && limit.includes(department as string));
}
