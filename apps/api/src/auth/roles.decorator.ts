import { SetMetadata } from '@nestjs/common';
import type { AuthPrincipal } from './auth-token.service';

export type AdminRole = AuthPrincipal['role'];

export const ROLES_METADATA_KEY = 'integra:required-roles';

/**
 * The roles allowed to reach a handler. Absence of this decorator means "any authenticated
 * admin", which is the read-only default the existing endpoints already had.
 */
export const Roles = (...roles: AdminRole[]) => SetMetadata(ROLES_METADATA_KEY, roles);

// --- the rule-policy capability matrix ---------------------------------------------------
//
// Read is open to every admin role that sees every department (UnscopedOnlyGuard refuses the rest,
// 2026-12-23: a department does not see how the others are set up). Writing is not open to all: the wording of an auto-reply and the category descriptions
// reach the LLM prompt verbatim, so drafting is limited to RULE_EDITOR, and the moment a draft
// becomes what customers actually receive is limited to SUPER_ADMIN.

export const RULE_POLICY_READ_ROLES: readonly AdminRole[] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST', 'VIEWER'];

/** Create, save, validate and simulate a draft. Nothing here changes what the pipeline runs. */
export const RULE_POLICY_DRAFT_ROLES: readonly AdminRole[] = ['SUPER_ADMIN', 'RULE_EDITOR'];

/** Publish, roll back, and reload from YAML — the three actions that change live behaviour. */
export const RULE_POLICY_ACTIVATE_ROLES: readonly AdminRole[] = ['SUPER_ADMIN'];

/**
 * Taking a conversation over, replying to the customer from the dashboard, and closing it
 * (decided 2026-10-23): every signed-in role except VIEWER. The service token is refused by
 * RolesGuard, because the worker has no business speaking to a customer as a person.
 */
export const CONVERSATION_ACTION_ROLES: readonly AdminRole[] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST'];

/**
 * Correcting a message's category by hand, undoing that, and the options for the dialog: whoever
 * may answer the conversation (2026-12-29; super admin only before). Each only reaches the
 * conversations it can see, and LabelCorrectionsService keeps reports of misconduct and approved
 * corrections to a super admin. Every role can see a manual label in the thread.
 */
export const LABEL_MESSAGE_ROLES: readonly AdminRole[] = CONVERSATION_ACTION_ROLES;

/**
 * What the AI learns from those corrections: approving them, evaluations and rule suggestions
 * (docs/MANUAL-LABELING-PLAN.md, decided 2026-11-04). Super admin only.
 */
export const MANUAL_LABEL_ROLES: readonly AdminRole[] = ['SUPER_ADMIN'];

/**
 * Uploading, processing, retrying, relabelling and reindexing a knowledge document (audit
 * 2026-11-19, docs/DEPARTMENT-SCOPING-PLAN.md Tahap 0). A department admin only reaches its own
 * departments' documents (assertWritable), and may archive and restore those. Deleting stays
 * SUPER_ADMIN's alone. The service token is refused by RolesGuard.
 */
export const KNOWLEDGE_WRITE_ROLES: readonly AdminRole[] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'KNOWLEDGE_EDITOR'];

/**
 * The settings of one department: its part of the rule policy, its PICs, its email answers and
 * taking its knowledge documents out of use (2026-12-23). Every handler also checks that the
 * department is one of the caller's, with assertDepartment.
 */
export const DEPARTMENT_SETTINGS_ROLES: readonly AdminRole[] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN'];
