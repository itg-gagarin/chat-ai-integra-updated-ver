import type { AdminRole } from '../../departments.ts';

/**
 * Settings → Users (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 6): the rules of the account forms,
 * as plain functions so the Node tests can check them. The server (`/api/v1/admin-users`) applies
 * the same rules and is the authority; these only let the form name a problem before it is sent.
 */

export const MIN_PASSWORD_LENGTH = 12;

/** One account as `GET /admin-users` returns it. Never a password. */
export interface AdminAccount {
  id: string;
  email: string;
  display_name: string;
  role: AdminRole;
  status: 'ACTIVE' | 'DISABLED';
  departments: string[];
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export const ROLE_OPTIONS: ReadonlyArray<{ value: AdminRole; label: string; hint: string }> = [
  { value: 'SUPER_ADMIN', label: 'Super admin', hint: 'Everything, including users, publishing rules and settings. Always sees every department.' },
  { value: 'RULE_EDITOR', label: 'Rule editor', hint: 'Drafts category routing for a super admin to publish, and handles conversations.' },
  { value: 'KNOWLEDGE_EDITOR', label: 'Knowledge editor', hint: 'Uploads and relabels knowledge documents, and handles conversations.' },
  { value: 'ANALYST', label: 'Analyst', hint: 'Reads reports and handles conversations: take over, reply, close.' },
  { value: 'VIEWER', label: 'Viewer', hint: 'Reads everything it can see, changes nothing.' },
];

export const roleLabel = (role: string) => ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role;

export interface AccountForm {
  email: string;
  display_name: string;
  role: AdminRole;
  departments: string[];
  password: string;
}

export type AccountField = keyof AccountForm;

export const emptyAccountForm = (): AccountForm => ({ email: '', display_name: '', role: 'ANALYST', departments: [], password: '' });

export const formFromAccount = (account: AdminAccount): AccountForm => ({
  email: account.email, display_name: account.display_name, role: account.role, departments: [...account.departments], password: '',
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function passwordProblem(password: string): string | undefined {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > 256) return 'Use at most 256 characters.';
  return undefined;
}

/** What is wrong with the form, per field. `editing`: email and password are not part of an edit. */
export function accountFormProblems(form: AccountForm, editing: boolean): Partial<Record<AccountField, string>> {
  const problems: Partial<Record<AccountField, string>> = {};
  if (!editing) {
    if (!form.email.trim()) problems.email = 'Enter the email this person signs in with.';
    else if (!EMAIL.test(form.email.trim())) problems.email = 'This email does not look right, for example name@integragroup.co.id';
    const password = passwordProblem(form.password);
    if (password) problems.password = password;
  }
  if (!form.display_name.trim()) problems.display_name = 'Enter a name.';
  if (form.role === 'SUPER_ADMIN' && form.departments.length) {
    problems.departments = 'A super admin always sees every department.';
  }
  return problems;
}

/** Keeps the department list in the order the form offers them, whatever order they were ticked in. */
export function toggleDepartment(offered: readonly string[], current: readonly string[], department: string, on: boolean): string[] {
  const next = new Set(current);
  if (on) next.add(department); else next.delete(department);
  return offered.filter((code) => next.has(code));
}

/** The body of `POST /admin-users`. A super admin is sent with no departments. */
export function createPayload(form: AccountForm) {
  return {
    email: form.email.trim().toLowerCase(),
    display_name: form.display_name.trim(),
    role: form.role,
    departments: form.role === 'SUPER_ADMIN' ? [] : form.departments,
    password: form.password,
  };
}

/** Only what changed, for `POST /admin-users/:id/update`; null when nothing did. */
export function updatePatch(before: AdminAccount, form: AccountForm): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {};
  const departments = form.role === 'SUPER_ADMIN' ? [] : form.departments;
  if (form.display_name.trim() !== before.display_name) patch.display_name = form.display_name.trim();
  if (form.role !== before.role) patch.role = form.role;
  if (departments.join() !== before.departments.join()) patch.departments = departments;
  return Object.keys(patch).length ? patch : null;
}

/**
 * Why a row action is not offered to this account, or null when it is. The server refuses the
 * same things; saying so on the row saves a round trip that can only fail.
 */
export function disableBlocked(account: AdminAccount, me: string | undefined, accounts: readonly AdminAccount[]): string | null {
  if (account.id === me) return 'You cannot disable your own account.';
  if (account.role === 'SUPER_ADMIN' && account.status === 'ACTIVE'
    && !accounts.some((other) => other.id !== account.id && other.role === 'SUPER_ADMIN' && other.status === 'ACTIVE')) {
    return 'At least one active super admin must remain.';
  }
  return null;
}
