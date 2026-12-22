/**
 * Departments on admin accounts (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 6). Plain helpers, no
 * React, so the Node tests can import them.
 *
 * The role says what an account may do; the departments say which customers' data it sees. An
 * empty list means every department, and a super admin always sees every department. The server
 * enforces all of this; these helpers only decide what the dashboard shows, so a stale copy can
 * hide a button but never grant one.
 */

/** The message categories an account can be limited to. OTHERS is for unlimited accounts only. */
export const ADMIN_DEPARTMENTS = ['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM'] as const;
export type AdminDepartment = (typeof ADMIN_DEPARTMENTS)[number];

export type AdminRole = 'SUPER_ADMIN' | 'RULE_EDITOR' | 'KNOWLEDGE_EDITOR' | 'ANALYST' | 'VIEWER';

/** The slice of the signed-in user these helpers read. `departments` is absent in an old session. */
export interface ScopedUser { role: AdminRole; departments?: readonly string[] }

/** The departments the account is limited to, or an empty list when it sees every department. */
export function limitOf(user: ScopedUser | null | undefined): string[] {
  if (!user || user.role === 'SUPER_ADMIN') return [];
  return [...(user.departments ?? [])];
}

/** True when the account sees only some departments. */
export function isLimited(user: ScopedUser | null | undefined): boolean {
  return limitOf(user).length > 0;
}

/** "SALES", "SALES and EXIM", "SALES, HR and EXIM". Category codes stay as they are. */
export function departmentPhrase(departments: readonly string[]): string {
  if (departments.length <= 1) return departments[0] ?? '';
  return `${departments.slice(0, -1).join(', ')} and ${departments[departments.length - 1]}`;
}

/** What an account sees, for the shell and the Users table: "All departments" or "SALES, EXIM". */
export function scopeLabel(user: ScopedUser | null | undefined): string {
  const limit = limitOf(user);
  return limit.length ? limit.join(', ') : 'All departments';
}

/**
 * The tail of an empty-state sentence for a limited account, empty otherwise:
 * `No conversations yet${inScope(user)}` → "No conversations yet in SALES and EXIM".
 */
export function inScope(user: ScopedUser | null | undefined): string {
  const limit = limitOf(user);
  return limit.length ? ` in ${departmentPhrase(limit)}` : '';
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
  return limit.length ? all.filter((department) => limit.includes(department)) : [...all];
}

/** Whether this account may change a document with this department (the server's rule). */
export function canWriteKnowledgeDocument(user: ScopedUser | null | undefined, department: string | null | undefined): boolean {
  const limit = limitOf(user);
  return !limit.length || (Boolean(department) && limit.includes(department as string));
}
