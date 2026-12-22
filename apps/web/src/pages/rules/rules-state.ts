import type {
  AdminRole, EditablePolicy, PolicyOverview, ValidationIssue,
} from '../rules-policy.types';

/**
 * The decisions the Rules page makes, as plain functions.
 *
 * They live apart from the components so they can be tested without a DOM, and so there is exactly
 * one answer to "may this person publish?" rather than one per button. None of this is security:
 * the server decides, and these functions only decide what is worth showing.
 */

// --- navigation ---------------------------------------------------------------------------

/**
 * The page's views, shown as tabs under the draft bar. Categories holds what used to be four
 * sections (summary, category definitions, replies and destinations), because the redesign puts a
 * category's examples, its auto-reply and its PIC chain side by side. Simulate and History are
 * also reachable from the draft bar.
 */
export const RULES_VIEWS = [
  { id: 'categories', label: 'Categories' },
  { id: 'product', label: 'Product routing' },
  { id: 'intake', label: 'Sales intake' },
  { id: 'advanced', label: 'Advanced' },
  { id: 'test', label: 'Simulate' },
  { id: 'history', label: 'History' },
] as const;
export type RulesView = (typeof RULES_VIEWS)[number]['id'];

export const EDITOR_SECTIONS = [
  { id: 'overview', label: 'Summary', blurb: 'The rules in use right now.' },
  { id: 'categories', label: 'Categories', blurb: 'How the AI recognises each kind of message.' },
  { id: 'response', label: 'Auto-reply', blurb: 'What the sender receives.' },
  { id: 'routing', label: 'Forward to', blurb: 'Which team receives each kind of message.' },
  { id: 'product', label: 'Product routing', blurb: 'Sales messages split by product.' },
  { id: 'intake', label: 'Sales intake', blurb: 'What is asked before a lead goes to a PIC.' },
  { id: 'advanced', label: 'Advanced', blurb: 'Fallbacks, system protections and technical status.' },
] as const;
export type EditorSection = (typeof EDITOR_SECTIONS)[number]['id'];

/** The view that shows a section's fields. */
export function viewForSection(section: EditorSection): RulesView {
  switch (section) {
    case 'product': return 'product';
    case 'intake': return 'intake';
    case 'advanced': return 'advanced';
    default: return 'categories';
  }
}

/** Issue counts per view, for the badges on the tabs. */
export function issuesByView(issues: ValidationIssue[]): Partial<Record<RulesView, number>> {
  const counts: Partial<Record<RulesView, number>> = {};
  for (const issue of issues) {
    const view = viewForSection(sectionForIssue(issue));
    counts[view] = (counts[view] ?? 0) + 1;
  }
  return counts;
}

/**
 * Which editor section a validation issue belongs to, so "6 issues to fix" can take the user to
 * the field instead of leaving them to hunt for it.
 */
export function sectionForIssue(issue: ValidationIssue): EditorSection {
  switch (issue.document) {
    case 'categories': return 'categories';
    case 'response_policy': return 'response';
    case 'routing': return 'routing';
    case 'product_routing': return 'product';
    case 'sales_intake': return 'intake';
    case 'fallback': return 'advanced';
    default: return 'overview';
  }
}

/** Issue counts per section, for the badges on the section list. */
export function issuesBySection(issues: ValidationIssue[]): Partial<Record<EditorSection, number>> {
  const counts: Partial<Record<EditorSection, number>> = {};
  for (const issue of issues) {
    const section = sectionForIssue(issue);
    counts[section] = (counts[section] ?? 0) + 1;
  }
  return counts;
}

// --- capabilities -------------------------------------------------------------------------

export interface Capabilities {
  /** May open a draft and change its contents. */
  edit: boolean;
  /** May publish or roll back. */
  publish: boolean;
  /** May run a draft simulation. */
  simulate: boolean;
  /** Everyone signed in may read. */
  read: boolean;
}

/**
 * Mirrors the server's matrix. The server is the authority — every one of these actions is
 * re-checked by RolesGuard — so a stale copy here can only ever hide a button, never grant one.
 *
 * `limited`: the account sees only some departments. The policy applies to every category at
 * once, so such an account reads it but does not draft (docs/DEPARTMENT-SCOPING-PLAN.md §2).
 */
export function capabilitiesFor(role?: AdminRole, limited = false): Capabilities {
  const edit = (role === 'SUPER_ADMIN' || role === 'RULE_EDITOR') && !limited;
  return { read: Boolean(role), edit, simulate: edit, publish: role === 'SUPER_ADMIN' };
}

// --- the draft workflow -------------------------------------------------------------------

export type WorkflowStep = 'start' | 'save' | 'validate' | 'test' | 'publish' | 'awaiting-publisher' | 'read-only';

export interface WorkflowState {
  /** The one action that should carry visual weight right now. */
  step: WorkflowStep;
  hasDraft: boolean;
  dirty: boolean;
  /** null until the draft has been checked in this session. */
  valid: boolean | null;
  canPublish: boolean;
  /** Why publish is unavailable, in words, or null when it is available. */
  publishBlockedReason: string | null;
}

export function workflowStateFor(input: {
  capabilities: Capabilities;
  hasDraft: boolean;
  dirty: boolean;
  valid: boolean | null;
}): WorkflowState {
  const { capabilities, hasDraft, dirty, valid } = input;
  const base = { hasDraft, dirty, valid };

  if (!capabilities.edit) {
    return { ...base, step: 'read-only', canPublish: false, publishBlockedReason: 'Your role can only view the rules.' };
  }
  if (!hasDraft) {
    return { ...base, step: 'start', canPublish: false, publishBlockedReason: 'There is no draft to publish yet.' };
  }

  // Unsaved edits are invisible to the server, so publishing them would publish the previous save.
  if (dirty) {
    return { ...base, step: 'save', canPublish: false, publishBlockedReason: 'Save the draft before you publish it.' };
  }
  if (valid === false) {
    return { ...base, step: 'validate', canPublish: false, publishBlockedReason: 'Some fields still need fixing.' };
  }
  if (valid === null) {
    return { ...base, step: 'validate', canPublish: false, publishBlockedReason: 'Check the draft first.' };
  }
  if (!capabilities.publish) {
    return { ...base, step: 'awaiting-publisher', canPublish: false, publishBlockedReason: 'Only a super admin can publish.' };
  }
  return { ...base, step: 'publish', canPublish: true, publishBlockedReason: null };
}

// --- the landing summary --------------------------------------------------------------------

export interface DestinationSummary {
  routing_key: string;
  label: string;
  kind: 'general' | 'product' | 'misconduct' | 'archived' | 'unknown';
  usable_pic_count: number;
}

export interface OverviewStats {
  activeVersionLabel: string;
  publishedAt: string | null;
  publishedBy: string | null;
  hasDraft: boolean;
  draftVersion: number | null;
  categoryCount: number;
  activeProductGroups: number;
  productRoutingEnabled: boolean;
  /** Destinations a message can be sent to that currently have nobody on them. */
  unstaffedDestinations: DestinationSummary[];
  /** A published policy that would not compile, so the runtime is on YAML. */
  degradedReason: string | null;
}

export function overviewStats(
  overview: PolicyOverview,
  destinations: DestinationSummary[] = [],
): OverviewStats {
  const products = overview.editable.product_routing;
  const enabled = products.enabled;
  return {
    activeVersionLabel: overview.active.source === 'DATABASE' ? `v${overview.active.version}` : 'Built-in rules',
    publishedAt: overview.active.published_at,
    publishedBy: overview.active.published_by_email,
    hasDraft: Boolean(overview.draft),
    draftVersion: overview.draft?.version ?? null,
    categoryCount: Object.keys(overview.editable.categories.definitions).length,
    activeProductGroups: products.groups.filter((group) => group.active).length,
    productRoutingEnabled: enabled,
    // An archived or unrecognised desk receiving nothing is expected, not a warning. A general
    // desk or an ACTIVE product desk with nobody on it is the thing worth surfacing.
    unstaffedDestinations: destinations.filter((destination) =>
      destination.usable_pic_count === 0
      && (destination.kind === 'general' || (destination.kind === 'product' && enabled))),
    degradedReason: overview.active.degraded_reason,
  };
}

// --- product group list ----------------------------------------------------------------------

export type ProductFilter = 'all' | 'active' | 'archived' | 'unstaffed';

export const PRODUCT_FILTERS: ReadonlyArray<{ id: ProductFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'archived', label: 'Archived' },
  { id: 'unstaffed', label: 'No PIC' },
];

export function filterProductGroups(
  groups: EditablePolicy['product_routing']['groups'],
  options: { filter: ProductFilter; search: string; staffing: Record<string, number> },
) {
  const needle = options.search.trim().toLowerCase();
  return groups.filter((group) => {
    if (needle && !`${group.label} ${group.code}`.toLowerCase().includes(needle)) return false;
    switch (options.filter) {
      case 'active': return group.active;
      case 'archived': return !group.active;
      // "No PIC" is only meaningful for a group that is actually receiving messages.
      case 'unstaffed': return group.active && (options.staffing[group.routing_key] ?? 0) === 0;
      default: return true;
    }
  });
}

/** Turns "Lampu Rotan" into LAMPU_ROTAN — the permanent code behind a new group's name. */
export function toProductCode(label: string): string {
  return label
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    .slice(0, 64);
}

/** Where a product group's messages actually land, given who staffs its desk. */
export function productDestinationState(input: { active: boolean; routingKey: string; staffing: Record<string, number> }) {
  const staffed = input.staffing[input.routingKey] ?? 0;
  if (!input.active) return { tone: 'neutral' as const, label: 'Archived', detail: 'Matching messages go to General sales.' };
  if (staffed === 0) return { tone: 'warning' as const, label: 'No PIC', detail: 'Matching messages go to General sales until a PIC is added.' };
  return {
    tone: 'success' as const,
    label: staffed === 1 ? '1 PIC' : `${staffed} PICs`,
    detail: staffed === 1 ? 'One main PIC, no backup.' : `One main PIC and ${staffed - 1} ${staffed === 2 ? 'backup' : 'backups'}.`,
  };
}

// --- unsaved-work protection ------------------------------------------------------------------

export type UnsavedChanges = {
  /** True when something on this page would be lost by leaving it. */
  dirty: boolean;
  /** Which parts are unsaved, so the dialog can say what is at stake rather than just "changes". */
  reasons: Array<'policy' | 'note'>;
};

/**
 * What would be lost if the user left the Rules page right now.
 *
 * The note needs its own comparison rather than a simple "is it non-empty": it is not cleared after
 * a save, so a note that has already reached the server would otherwise look unsaved forever and
 * make every subsequent navigation prompt. `sentNote` is the last value the server acknowledged.
 */
export function unsavedChangesFor(input: {
  policyDirty: boolean;
  note: string;
  sentNote: string;
}): UnsavedChanges {
  const reasons: Array<'policy' | 'note'> = [];
  if (input.policyDirty) reasons.push('policy');
  if (input.note.trim() !== input.sentNote.trim()) reasons.push('note');
  return { dirty: reasons.length > 0, reasons };
}

/**
 * Whether a client-side route change should be intercepted.
 *
 * Switching between the views (Categories, Simulate, History and the rest) is component
 * state, not routing, so it never reaches this function. A same-route navigation (a search or hash
 * change, or re-clicking the current nav item) keeps the user on the page and so is not blocked
 * either — prompting there would be a prompt with nothing behind it.
 */
export function shouldBlockNavigation(input: {
  dirty: boolean;
  currentPathname: string;
  nextPathname: string;
}): boolean {
  if (!input.dirty) return false;
  return input.currentPathname !== input.nextPathname;
}

/** The sentence the confirmation dialog leads with, named after what is actually unsaved. */
export function unsavedChangesMessage(reasons: UnsavedChanges['reasons']): string {
  const hasPolicy = reasons.includes('policy');
  const hasNote = reasons.includes('note');
  if (hasPolicy && hasNote) return 'Your rule changes and the note you wrote are not saved yet.';
  if (hasNote) return 'The note you wrote is not saved yet.';
  return 'Your rule changes are not saved yet.';
}
