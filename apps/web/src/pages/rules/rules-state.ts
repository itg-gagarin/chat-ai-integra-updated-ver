import type {
  AdminRole, EditablePolicy, PolicyOverview, ValidationIssue,
} from '../rules-policy.types';
import { t } from '../../i18n/t.ts';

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
  { id: 'categories', label: t('Categories') },
  { id: 'product', label: t('Product routing') },
  { id: 'intake', label: t('Sales questions') },
  { id: 'advanced', label: t('Advanced') },
  { id: 'test', label: t('Simulate') },
  { id: 'history', label: t('History') },
] as const;
export type RulesView = (typeof RULES_VIEWS)[number]['id'];

export const EDITOR_SECTIONS = [
  { id: 'overview', label: t('Summary'), blurb: t('The rules in use right now.') },
  { id: 'categories', label: t('Categories'), blurb: t('How the AI recognises each kind of message.') },
  { id: 'response', label: t('Auto-reply'), blurb: t('What the sender receives.') },
  { id: 'routing', label: t('Forward to'), blurb: t('Which team receives each kind of message.') },
  { id: 'product', label: t('Product routing'), blurb: t('Sales messages split by product.') },
  { id: 'intake', label: t('Sales questions'), blurb: t('What is asked before a lead goes to a PIC.') },
  { id: 'advanced', label: t('Advanced'), blurb: t('Fallbacks, system protections and technical status.') },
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
    // What is not one category's own is shared by all of them, and edited under Advanced.
    case 'categories': return issue.path && !issue.path.includes('definitions') ? 'advanced' : 'categories';
    case 'response_policy': return /limits|pic_contact_line|must_|complaint_tone/.test(issue.path) ? 'advanced' : 'response';
    case 'routing': return 'routing';
    case 'product_routing': return 'product';
    // A category's own checklist is edited with the category; only the Sales one has its own tab.
    case 'sales_intake': return issue.path.includes('checklists.') ? 'categories' : 'intake';
    case 'fallback': return 'advanced';
    default: return 'overview';
  }
}

/** The validator's own words, in plain ones. Anything else is the server's sentence and stays as it is. */
export function plainMessage(message: string): string {
  const number = (pattern: RegExp) => message.match(pattern)?.[1];
  if (message === 'Required') return t('Fill this in.');
  const least = number(/^String must contain at least (\d+) character/);
  if (least) return least === '1' ? t('Fill this in.') : t('Use at least {0} characters.', least);
  const most = number(/^String must contain at most (\d+) character/);
  if (most) return t('Use at most {0} characters.', most);
  if (/^Array must contain at least/.test(message)) return t('Add at least one.');
  const low = number(/^Number must be greater than or equal to ([\d.]+)/);
  if (low) return t('Use {0} or more.', low);
  const high = number(/^Number must be less than or equal to ([\d.]+)/);
  return high ? t('Use {0} or less.', high) : message;
}

/** Where an issue is, as a person would say it: "INTERNAL_AUDIT, question 1". */
export function issuePlace(issue: ValidationIssue, codes: readonly string[]): string {
  const code = codes.find((entry) => new RegExp(`(^|\\.)${entry}(\\.|$)`).test(issue.path));
  const section = EDITOR_SECTIONS.find((entry) => entry.id === sectionForIssue(issue))!.label;
  const question = issue.path.match(/fields\.(\d+)/);
  if (question) return t('{0}, question {1}', code ?? section, Number(question[1]) + 1);
  return code ? `${code}, ${section.toLowerCase()}` : section;
}

/** The policy with the empty lines of its lists taken out: a list is typed one entry per line. */
export function withoutBlankLines<T>(value: T): T {
  if (Array.isArray(value)) {
    return (value.every((entry) => typeof entry === 'string') ? value.map((entry) => entry.trim()).filter(Boolean) : value.map(withoutBlankLines)) as T;
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withoutBlankLines(entry)])) as T;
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
    return { ...base, step: 'read-only', canPublish: false, publishBlockedReason: t('Your role can only view the rules.') };
  }
  if (!hasDraft) {
    return { ...base, step: 'start', canPublish: false, publishBlockedReason: t('There is no draft to publish yet.') };
  }

  // Unsaved edits are invisible to the server, so publishing them would publish the previous save.
  if (dirty) {
    return { ...base, step: 'save', canPublish: false, publishBlockedReason: t('Save the draft before you publish it.') };
  }
  if (valid === false) {
    return { ...base, step: 'validate', canPublish: false, publishBlockedReason: t('Some fields still need fixing.') };
  }
  if (valid === null) {
    return { ...base, step: 'validate', canPublish: false, publishBlockedReason: t('Check the draft first.') };
  }
  if (!capabilities.publish) {
    return { ...base, step: 'awaiting-publisher', canPublish: false, publishBlockedReason: t('Only a super admin can publish.') };
  }
  return { ...base, step: 'publish', canPublish: true, publishBlockedReason: null };
}

// --- the landing summary --------------------------------------------------------------------

export interface DestinationSummary {
  routing_key: string;
  label: string;
  kind: 'general' | 'product' | 'project' | 'misconduct' | 'archived' | 'unknown';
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
  /** Categories that answer a customer while nobody is told about the message. */
  replyWithoutForward: string[];
  /** A published policy that would not compile, so the runtime is on YAML. */
  degradedReason: string | null;
}

export function overviewStats(
  overview: PolicyOverview,
  destinations: DestinationSummary[] = [],
  /** What is on screen: the draft while one is open, so a warning shows before publishing. */
  shown: EditablePolicy = overview.editable,
): OverviewStats {
  const live = Object.entries(shown.categories.definitions).filter(([, definition]) => definition.active).map(([code]) => code);
  const behaviour = shown.routing.behaviour;
  const receiving = new Set(live.filter((code) => behaviour[code]?.forward !== false).map((code) => shown.routing.pic_category[code] ?? code));
  const products = overview.editable.product_routing;
  const enabled = products.enabled;
  return {
    activeVersionLabel: overview.active.source === 'DATABASE' ? `v${overview.active.version}` : t('Built-in rules'),
    publishedAt: overview.active.published_at,
    publishedBy: overview.active.published_by_email,
    hasDraft: Boolean(overview.draft),
    draftVersion: overview.draft?.version ?? null,
    categoryCount: Object.keys(overview.editable.categories.definitions).length,
    activeProductGroups: products.groups.filter((group) => group.active).length,
    productRoutingEnabled: enabled,
    // An archived or unrecognised desk receiving nothing is expected, not a warning. A general
    // desk some category forwards to, or an ACTIVE product desk, with nobody on it is worth surfacing.
    unstaffedDestinations: destinations.filter((destination) =>
      destination.usable_pic_count === 0
      && ((destination.kind === 'general' && receiving.has(destination.routing_key)) || (destination.kind === 'product' && enabled))),
    replyWithoutForward: live.filter((code) => behaviour[code]?.auto_reply && !behaviour[code]?.forward),
    degradedReason: overview.active.degraded_reason,
  };
}

// --- product group list ----------------------------------------------------------------------

export type ProductFilter = 'all' | 'active' | 'archived' | 'unstaffed';

export const PRODUCT_FILTERS: ReadonlyArray<{ id: ProductFilter; label: string }> = [
  { id: 'all', label: t('All') },
  { id: 'active', label: t('Active') },
  { id: 'archived', label: t('Archived') },
  { id: 'unstaffed', label: t('No PIC') },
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

// --- categories --------------------------------------------------------------------------------

/** Whether misconduct reports go to Internal Audit under this policy: from the moment that category is active. */
export function reportsGoToAudit(definitions: Record<string, { active: boolean } | undefined>): boolean {
  return definitions.INTERNAL_AUDIT?.active === true;
}

/** "Internal audit" becomes INTERNAL_AUDIT: the permanent code behind a new category's name. */
export const toCategoryCode = (label: string): string => toProductCode(label).slice(0, 40).replace(/_+$/, '');

/** Why this code cannot be used for a new category, or null. The server checks the same things. */
export function categoryCodeProblem(code: string, existing: readonly string[]): string | null {
  if (!/^(?=.{2,40}$)[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(code)) return t('Use 2 to 40 capital letters, numbers and single underscores, starting with a letter.');
  if (existing.includes(code)) return t('{0} already exists.', code);
  if (['GENERAL', 'UNKNOWN', 'ALL', 'NONE', 'UNCLASSIFIED'].includes(code)) return t('{0} is reserved by the system. Choose another code.', code);
  // A team belongs to a category by its first word: SALES_DOORS is a Sales team.
  const clash = existing.find((other) => code.startsWith(`${other}_`) || other.startsWith(`${code}_`));
  return clash ? t('{0} and {1} would share teams. Choose a code that does not start with the other one.', code, clash) : null;
}

/**
 * Adds a category to the draft on screen, just before OTHERS. It starts silent and forwards to its
 * own team; the reply texts are the server's defaults and appear after the first save.
 */
export function addCategory(policy: EditablePolicy, entry: { code: string; label: string; summary: string; example: string }): void {
  const { OTHERS, ...others } = policy.categories.definitions;
  policy.categories.definitions = {
    ...others,
    [entry.code]: {
      label: entry.label.trim(), active: true, summary: entry.summary.trim(), includes: [entry.summary.trim()], excludes: [],
      examples: [{ text: entry.example.trim(), language: 'id', why: t('Belongs to {0}.', entry.label.trim()) }],
    },
    ...(OTHERS ? { OTHERS } : {}),
  };
  policy.categories.remove = policy.categories.remove?.filter((code) => code !== entry.code);
  policy.routing.pic_category[entry.code] = entry.code;
  policy.routing.behaviour[entry.code] = { auto_reply: false, include_pic_contact: false, forward: true, reply_mode: 'ai', confidential: false, resolvable: false };
}

/** Takes a never-published category out of the draft on screen, with everything that names it. */
export function removeCategory(policy: EditablePolicy, code: string): void {
  delete policy.categories.definitions[code];
  policy.categories.discriminators = policy.categories.discriminators.filter((entry) => !entry.pair.includes(code));
  policy.categories.remove = [...(policy.categories.remove ?? []).filter((entry) => entry !== code), code];
  delete policy.routing.behaviour[code];
  delete policy.routing.pic_category[code];
  for (const [category, target] of Object.entries(policy.routing.pic_category)) {
    if (target === code) policy.routing.pic_category[category] = category;
  }
  delete policy.response_policy.categories[code];
  delete policy.sales_intake?.checklists[code];
}

/** The API accepts no more than this many questions in one category's checklist. */
export const MAX_CHECKLIST_QUESTIONS = 8;

/** The key a new question's answers are stored under: "Company name" becomes company_name. */
export function questionKey(label: string, taken: string[]): string {
  const words = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 36).replace(/_+$/, '');
  const base = words.length < 2 ? 'question' : words;
  let key = base;
  for (let next = 2; taken.includes(key); next += 1) key = `${base}_${next}`;
  return key;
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
  if (!input.active) return { tone: 'neutral' as const, label: t('Archived'), detail: t('Matching messages go to General sales.') };
  if (staffed === 0) return { tone: 'warning' as const, label: t('No PIC'), detail: t('Matching messages go to General sales until a PIC is added.') };
  return {
    tone: 'success' as const,
    label: staffed === 1 ? '1 PIC' : t('{0} PICs', staffed),
    detail: staffed === 1 ? t('One main PIC, no backup.') : t('One main PIC and {0} {1}.', staffed - 1, staffed === 2 ? t('backup') : t('backups')),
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
  if (hasPolicy && hasNote) return t('Your rule changes and the note you wrote are not saved yet.');
  if (hasNote) return t('The note you wrote is not saved yet.');
  return t('Your rule changes are not saved yet.');
}
