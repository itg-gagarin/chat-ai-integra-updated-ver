import { MESSAGE_CATEGORIES } from '@integra/shared';
import type { AuthPrincipal } from './auth-token.service';

/**
 * The departments an admin account can be limited to (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 1):
 * the message categories a conversation can belong to, minus OTHERS. OTHERS and conversations not
 * classified yet are seen only by accounts without a limit. Migration 027 checks the same list.
 */
export const ADMIN_DEPARTMENTS = MESSAGE_CATEGORIES.filter(
  (category): category is Exclude<(typeof MESSAGE_CATEGORIES)[number], 'OTHERS'> => category !== 'OTHERS',
);

export type AdminDepartment = (typeof ADMIN_DEPARTMENTS)[number];

/** What a caller may see: everything, or only the conversations of these categories. */
export type DataScope =
  | { all: true }
  | { all: false; categories: readonly AdminDepartment[] };

/**
 * The data scope of a request.
 *
 * - No principal is the worker's service token, which sees everything.
 * - A super admin, or an account with no departments, sees everything.
 * - Anyone else sees only their departments.
 *
 * A principal without `departments` was not resolved by AdminGuard. That is a wiring mistake, so
 * it throws rather than guess: guessing "everything" would quietly undo the limit.
 */
export function scopeOf(principal: AuthPrincipal | undefined): DataScope {
  if (!principal) return { all: true };
  if (!principal.departments) throw new Error('Principal has no departments: the request did not pass AdminGuard');
  if (principal.role === 'SUPER_ADMIN' || principal.departments.length === 0) return { all: true };
  return { all: false, categories: principal.departments };
}
