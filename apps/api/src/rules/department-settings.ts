import { applyEditablePatch, toEditableView, type EditablePolicyPatch, type EditablePolicyView } from './rule-policy.editable';
import type { RulePolicySnapshot } from './rule-policy.schema';

/**
 * One department's part of the rule policy (docs/DEPARTMENT-SCOPING-PLAN.md, 2026-12-23).
 *
 * A department admin edits this and nothing else: what the AI looks for in the department's own
 * messages, what it answers, and what it asks. The name, archiving, confidentiality, where messages
 * are forwarded and everything shared by all categories stay with a super admin.
 */

/** Whose settings hold the one reply to every report of misconduct: Internal audit's once that category is active, HR's until then. */
export const misconductOwner = (view: EditablePolicyView) => (view.categories.definitions.INTERNAL_AUDIT?.active ? 'INTERNAL_AUDIT' : 'HR');

/**
 * The parts of `patch` a department may change, for its own code only. Copied out by name, so
 * whatever else a request carries is not refused but never read.
 */
export function departmentPatch(patch: EditablePolicyPatch, code: string, ownsMisconduct: boolean): EditablePolicyPatch {
  const definition = patch.categories?.definitions?.[code];
  const behaviour = patch.routing?.behaviour?.[code];
  const reply = patch.response_policy?.categories?.[code];
  const misconduct = ownsMisconduct ? patch.response_policy?.misconduct_report : undefined;
  const intake = patch.sales_intake;
  const checklist = code === 'SALES' || code === 'OTHERS' ? undefined : intake?.checklists?.[code];
  return {
    ...(definition && { categories: { definitions: { [code]: {
      summary: definition.summary, includes: definition.includes, excludes: definition.excludes, examples: definition.examples,
      ...(definition.topics && { topics: definition.topics }),
    } } } }),
    ...(behaviour && { routing: { behaviour: { [code]: {
      auto_reply: behaviour.auto_reply, include_pic_contact: behaviour.include_pic_contact,
      reply_mode: behaviour.reply_mode, resolvable: behaviour.resolvable,
    } } } }),
    ...((reply || misconduct) && { response_policy: {
      ...(reply && { categories: { [code]: { tone: reply.tone, messages: reply.messages, ...(reply.facts && { facts: reply.facts }) } } }),
      ...(misconduct && { misconduct_report: misconduct }),
    } }),
    ...(code === 'SALES' && intake
      ? { sales_intake: {
        enabled: intake.enabled, messages: intake.messages,
        fields: intake.fields?.map((field) => ({ key: field.key, label: field.label, questions: field.questions })),
      } }
      : checklist ? { sales_intake: { checklists: { [code]: checklist } } } : {}),
  };
}

/** The editable view with every other department, and the guidance shared by all of them, taken out. */
export function departmentView(view: EditablePolicyView, code: string): EditablePolicyView {
  const only = <T>(record: Record<string, T>): Record<string, T> => (record[code] === undefined ? {} : { [code]: record[code]! });
  const none = { id: '', en: '', zh: '' };
  const sales = code === 'SALES';
  return {
    categories: {
      business_domains: [], business_contexts: [], subject_precedence: '', direction_policy: '', purchase_policy: '',
      history_usage: '', confidence_policy: '', discriminators: [], others_reasons: {}, flags: {}, complaint_policy: '',
      definitions: only(view.categories.definitions),
    },
    routing: {
      pic_category: only(view.routing.pic_category), behaviour: only(view.routing.behaviour),
      others_replies: { unclear: false }, salutation_reply: false, others_forwards: {},
    },
    response_policy: {
      limits: view.response_policy.limits, pic_contact_line: view.response_policy.pic_contact_line,
      must_not_promise: [], must_not_contain: [], must_convey: [], complaint_tone: '',
      others_messages: { out_of_scope: none, media_no_caption: none, unclear: none, unclear_handover: none, salutation: none },
      misconduct_report: misconductOwner(view) === code ? view.response_policy.misconduct_report : none,
      categories: only(view.response_policy.categories),
    },
    fallback: { others_auto_ack: false },
    sales_intake: view.sales_intake && {
      enabled: sales && view.sales_intake.enabled,
      limits: view.sales_intake.limits,
      scope_policy: '',
      fields: sales ? view.sales_intake.fields : [],
      messages: sales ? view.sales_intake.messages : {},
      checklists: only(view.sales_intake.checklists),
      checklist_messages: view.sales_intake.checklist_messages,
    },
    product_routing: {
      enabled: sales && view.product_routing.enabled, minimum_confidence: view.product_routing.minimum_confidence,
      default_routing_key: view.product_routing.default_routing_key, groups: [],
    },
  };
}

const plain = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const same = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((entry, index) => same(entry, right[index]));
  if (!plain(left) || !plain(right)) return false;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => same(left[key], right[key]));
};

/** `after` where the draft still says what was live, the draft's own words where it does not. Lists move whole. */
function merge(before: unknown, after: unknown, draft: unknown): unknown {
  if (plain(after) && plain(draft)) {
    const known = plain(before) ? before : {};
    return Object.fromEntries(Object.keys(after).map((key) => [key, key in draft ? merge(known[key], after[key], draft[key]) : after[key]]));
  }
  return same(before, draft) ? after : draft;
}

/**
 * Brings a department's published change into a draft somebody has open, so that publishing the
 * draft later does not undo it. Null when the draft no longer has the category.
 */
export function mergeIntoDraft(before: RulePolicySnapshot, after: RulePolicySnapshot, draft: RulePolicySnapshot, code: string): RulePolicySnapshot | null {
  const views = [before, after, draft].map(toEditableView) as [EditablePolicyView, EditablePolicyView, EditablePolicyView];
  const owns = misconductOwner(views[1]) === code;
  if (!views[2].categories.definitions[code]) {
    const added = views[1].categories.definitions[code];
    if (!added || views[0].categories.definitions[code]) return null;
    // A category that is new in the published policy (quality-setup.ts): the draft gets it whole.
    const whole = departmentPatch(views[1] as EditablePolicyPatch, code, owns);
    return applyEditablePatch(draft, { ...whole, categories: { definitions: { [code]: added } } } as EditablePolicyPatch);
  }
  const [was, is, drafted] = views.map((view) => departmentPatch(view as EditablePolicyPatch, code, owns));
  // The draft may have no checklist yet: then the published one is taken as it is.
  return applyEditablePatch(draft, merge(was, is, drafted) as EditablePolicyPatch);
}
