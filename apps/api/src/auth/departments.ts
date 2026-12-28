import { ForbiddenException } from '@nestjs/common';
import type { AuthPrincipal } from './auth-token.service';

/**
 * The departments an admin account can be limited to (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 1):
 * the message categories a conversation can belong to, minus OTHERS. OTHERS and conversations not
 * classified yet are seen only by accounts without a limit. Any category that exists will do, since
 * categories are editable (migration 029); a trigger on admin_users checks it.
 */
export type AdminDepartment = string;

/**
 * What a caller may see: everything, or only the conversations of these categories.
 * `hide_confidential`: everything except categories marked confidential (Phase 2, item 8).
 */
export type DataScope =
  | { all: true; hide_confidential?: true }
  | {
      all: false; categories: readonly AdminDepartment[];
      /** Within a category that has teams here, only these teams' conversations (migration 043). */
      teams?: readonly string[];
    };

/** The teams a scope names within one category; empty means the whole category. */
export function teamsWithin(teams: readonly string[] | undefined, category: string): string[] {
  return (teams ?? []).filter((team) => team === category || team.startsWith(`${category}_`));
}

/**
 * The data scope of a request.
 *
 * - No principal is the worker's service token, which sees everything.
 * - A super admin sees everything.
 * - An account with no departments sees everything but confidential categories: those are for
 *   people given that department by name.
 * - Anyone else sees only their departments. A department admin always counts as limited, so one
 *   without departments (the database refuses it) would see nothing rather than everything.
 *
 * A principal without `departments` was not resolved by AdminGuard. That is a wiring mistake, so
 * it throws rather than guess: guessing "everything" would quietly undo the limit.
 */
export function scopeOf(principal: AuthPrincipal | undefined): DataScope {
  if (!principal) return { all: true };
  if (!principal.departments) throw new Error('Principal has no departments: the request did not pass AdminGuard');
  if (principal.role === 'SUPER_ADMIN') return { all: true };
  if (principal.departments.length === 0 && principal.role !== 'DEPARTMENT_ADMIN') return { all: true, hide_confidential: true };
  return { all: false, categories: principal.departments, ...(principal.teams?.length ? { teams: principal.teams } : {}) };
}

/** Refuses a change to a department that is not one of the caller's. */
export function assertDepartment(principal: AuthPrincipal | undefined, department: string): void {
  const scope = scopeOf(principal);
  if (!scope.all && !scope.categories.includes(department)) throw new ForbiddenException('This belongs to another department');
}
