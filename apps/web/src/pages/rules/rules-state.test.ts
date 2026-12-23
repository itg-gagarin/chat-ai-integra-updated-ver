import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  issuePlace, plainMessage, withoutBlankLines, addCategory, capabilitiesFor, categoryCodeProblem, filterProductGroups, issuesBySection, issuesByView, overviewStats, questionKey,
  productDestinationState, removeCategory, sectionForIssue, shouldBlockNavigation, reportsGoToAudit, toCategoryCode, toProductCode,
  unsavedChangesFor, unsavedChangesMessage, viewForSection, workflowStateFor,
  type DestinationSummary,
} from './rules-state.ts';
import type { PolicyOverview, ValidationIssue } from '../rules-policy.types';

/**
 * The Rules page's decisions, tested without a DOM.
 *
 * These are the behaviours a reviewer would otherwise have to click through: who may publish, when
 * publishing is blocked, where a validation issue sends you, and which product groups are quietly
 * falling back to General Sales. Rendering is not covered — the web package has no DOM test
 * environment, and adding one was out of scope — so anything visual is verified in the browser
 * instead, and noted as such in the report.
 */

const issue = (document: string, path = '', message = 'nope'): ValidationIssue => ({ document, path, message });

describe('capabilities', () => {
  it('lets SUPER_ADMIN do everything, including publish', () => {
    assert.deepEqual(capabilitiesFor('SUPER_ADMIN'), { read: true, edit: true, simulate: true, publish: true });
  });

  it('lets RULE_EDITOR draft, edit and simulate — but never publish', () => {
    const capabilities = capabilitiesFor('RULE_EDITOR');
    assert.equal(capabilities.edit, true);
    assert.equal(capabilities.simulate, true);
    assert.equal(capabilities.publish, false);
  });

  for (const role of ['VIEWER', 'ANALYST', 'KNOWLEDGE_EDITOR'] as const) {
    it(`leaves ${role} read-only`, () => {
      const capabilities = capabilitiesFor(role);
      assert.equal(capabilities.read, true);
      assert.equal(capabilities.edit, false);
      assert.equal(capabilities.simulate, false);
      assert.equal(capabilities.publish, false);
    });
  }

  it('leaves a rule editor limited to departments read-only, since the policy covers every category', () => {
    assert.deepEqual(capabilitiesFor('RULE_EDITOR', true), { read: true, edit: false, simulate: false, publish: false });
  });

  it('grants nothing without a role', () => {
    assert.deepEqual(capabilitiesFor(undefined), { read: false, edit: false, simulate: false, publish: false });
  });
});

describe('draft workflow', () => {
  const forRole = (role: Parameters<typeof capabilitiesFor>[0], state: { hasDraft: boolean; dirty: boolean; valid: boolean | null }) =>
    workflowStateFor({ capabilities: capabilitiesFor(role), ...state });

  it('offers "start a draft" when an editor has no draft', () => {
    const workflow = forRole('RULE_EDITOR', { hasDraft: false, dirty: false, valid: null });
    assert.equal(workflow.step, 'start');
    assert.equal(workflow.canPublish, false);
  });

  it('is read-only for a viewer even with a draft open', () => {
    const workflow = forRole('VIEWER', { hasDraft: true, dirty: false, valid: true });
    assert.equal(workflow.step, 'read-only');
    assert.equal(workflow.canPublish, false);
  });

  it('blocks publishing while edits are unsaved, and says why', () => {
    const workflow = forRole('SUPER_ADMIN', { hasDraft: true, dirty: true, valid: true });
    assert.equal(workflow.step, 'save');
    assert.equal(workflow.canPublish, false);
    assert.match(workflow.publishBlockedReason ?? '', /Save the draft/);
  });

  it('blocks publishing when validation has not been run', () => {
    const workflow = forRole('SUPER_ADMIN', { hasDraft: true, dirty: false, valid: null });
    assert.equal(workflow.step, 'validate');
    assert.equal(workflow.canPublish, false);
  });

  it('blocks publishing when validation failed', () => {
    const workflow = forRole('SUPER_ADMIN', { hasDraft: true, dirty: false, valid: false });
    assert.equal(workflow.step, 'validate');
    assert.equal(workflow.canPublish, false);
    assert.match(workflow.publishBlockedReason ?? '', /need fixing/);
  });

  it('lets a SUPER_ADMIN publish a saved, valid draft', () => {
    const workflow = forRole('SUPER_ADMIN', { hasDraft: true, dirty: false, valid: true });
    assert.equal(workflow.step, 'publish');
    assert.equal(workflow.canPublish, true);
    assert.equal(workflow.publishBlockedReason, null);
  });

  it('stops a RULE_EDITOR at the handover, with a saved and valid draft', () => {
    const workflow = forRole('RULE_EDITOR', { hasDraft: true, dirty: false, valid: true });
    assert.equal(workflow.step, 'awaiting-publisher');
    assert.equal(workflow.canPublish, false);
    assert.match(workflow.publishBlockedReason ?? '', /super admin/);
  });

  it('never lets a non-publisher publish, whatever the draft state', () => {
    for (const dirty of [true, false]) {
      for (const valid of [true, false, null]) {
        for (const role of ['RULE_EDITOR', 'VIEWER', 'ANALYST'] as const) {
          assert.equal(forRole(role, { hasDraft: true, dirty, valid }).canPublish, false);
        }
      }
    }
  });
});

describe('validation issues route to their section', () => {
  it('maps each document to the editor that owns it', () => {
    assert.equal(sectionForIssue(issue('categories')), 'categories');
    assert.equal(sectionForIssue(issue('response_policy')), 'response');
    assert.equal(sectionForIssue(issue('routing')), 'routing');
    assert.equal(sectionForIssue(issue('product_routing')), 'product');
    assert.equal(sectionForIssue(issue('fallback')), 'advanced');
  });

  it('falls back to the overview for anything unrecognised', () => {
    assert.equal(sectionForIssue(issue('snapshot')), 'overview');
  });

  it('counts issues per section for the navigation badges', () => {
    const counts = issuesBySection([
      issue('categories'), issue('categories'), issue('product_routing'), issue('fallback'),
    ]);
    assert.deepEqual(counts, { categories: 2, product: 1, advanced: 1 });
  });

  // Categories, replies and destinations share one view in the redesign.
  it('shows category, reply and routing issues on the Categories tab', () => {
    assert.equal(viewForSection('categories'), 'categories');
    assert.equal(viewForSection('response'), 'categories');
    assert.equal(viewForSection('routing'), 'categories');
    assert.equal(viewForSection('overview'), 'categories');
    assert.equal(viewForSection('product'), 'product');
    assert.equal(viewForSection('intake'), 'intake');
    assert.equal(viewForSection('advanced'), 'advanced');
  });

  it('counts issues per tab', () => {
    const counts = issuesByView([
      issue('categories'), issue('response_policy'), issue('routing'), issue('sales_intake'), issue('fallback'),
    ]);
    assert.deepEqual(counts, { categories: 3, intake: 1, advanced: 1 });
  });
});

const CODES = ['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM', 'OTHERS'];

describe("a category's checklist", () => {
  it('names an answer after its question, never twice the same', () => {
    assert.equal(questionKey('Company name', []), 'company_name');
    assert.equal(questionKey('Company name', ['company_name']), 'company_name_2');
    assert.equal(questionKey('公司', []), 'question');
    assert.equal(questionKey('2 Référence', []), 'reference');
    assert.match(questionKey('a'.repeat(80), ['a'.repeat(36)]), /^[a-z][a-z0-9_]{1,39}$/);
  });

  it('sends its problems to the category, and those of the Sales list to the Sales tab', () => {
    const at = (path: string): ValidationIssue => ({ document: 'sales_intake', path, message: 'x' });
    assert.equal(sectionForIssue(at('sales_intake.checklists.SUPPLIER.fields.0.label')), 'categories');
    assert.equal(sectionForIssue(at('sales_intake.fields.0.questions.id')), 'intake');
  });
});

describe('overview stats', () => {
  const overview = (patch: Partial<PolicyOverview> = {}): PolicyOverview => ({
    active: {
      source: 'DATABASE', version: 7, document_hash: 'abc', published_at: '2026-09-01T00:00:00Z',
      published_by_email: 'admin@integra.test', degraded_reason: null,
    },
    editable: {
      categories: { definitions: Object.fromEntries(CODES.map((code) => [code, { active: true }])), discriminators: [{ pair: ['HR', 'EXIM'] }] },
      routing: {
        pic_category: Object.fromEntries(CODES.map((code) => [code, code])),
        behaviour: Object.fromEntries(CODES.map((code) => [code, { auto_reply: code !== 'OTHERS', include_pic_contact: true, forward: true, reply_mode: 'ai', confidential: false, resolvable: false }])),
      },
      response_policy: { categories: Object.fromEntries(CODES.map((code) => [code, {}])) },
      product_routing: {
        enabled: true, minimum_confidence: 'medium', default_routing_key: 'SALES',
        groups: [
          { code: 'DOORS', active: true, routing_key: 'SALES_DOORS' },
          { code: 'MILLWORK', active: false, routing_key: 'SALES_MILLWORK' },
        ],
      },
    },
    draft: null, versions: [], locked_invariants: [], yaml_defaults: null,
    ...patch,
  } as unknown as PolicyOverview);

  const destination = (patch: Partial<DestinationSummary>): DestinationSummary =>
    ({ routing_key: 'SALES', label: 'Sales Umum', kind: 'general', usable_pic_count: 1, ...patch });

  it('summarises the live policy in business terms', () => {
    const stats = overviewStats(overview(), []);
    assert.equal(stats.activeVersionLabel, 'v7');
    assert.equal(stats.categoryCount, 6);
    assert.equal(stats.activeProductGroups, 1);
    assert.equal(stats.productRoutingEnabled, true);
    assert.equal(stats.hasDraft, false);
  });

  it('calls the YAML bootstrap by a name a business user understands', () => {
    const stats = overviewStats(overview({ active: { ...overview().active, source: 'YAML', version: null } }), []);
    assert.equal(stats.activeVersionLabel, 'Built-in rules');
  });

  it('flags a general desk with nobody on it', () => {
    const stats = overviewStats(overview(), [destination({ routing_key: 'HR', label: 'HRD', usable_pic_count: 0 })]);
    assert.equal(stats.unstaffedDestinations.length, 1);
    assert.equal(stats.unstaffedDestinations[0]!.label, 'HRD');
  });

  it('flags an active product desk with nobody on it', () => {
    const stats = overviewStats(overview(), [destination({ routing_key: 'SALES_DOORS', label: 'Pintu', kind: 'product', usable_pic_count: 0 })]);
    assert.equal(stats.unstaffedDestinations.length, 1);
  });

  it('does not flag an archived desk, which is expected to receive nothing', () => {
    const stats = overviewStats(overview(), [destination({ routing_key: 'SALES_OLD', kind: 'archived', usable_pic_count: 0 })]);
    assert.deepEqual(stats.unstaffedDestinations, []);
  });

  it('does not flag product desks while product routing is switched off', () => {
    const off = overview();
    (off.editable.product_routing as { enabled: boolean }).enabled = false;
    const stats = overviewStats(off, [destination({ routing_key: 'SALES_DOORS', kind: 'product', usable_pic_count: 0 })]);
    assert.deepEqual(stats.unstaffedDestinations, []);
    assert.equal(stats.productRoutingEnabled, false);
  });

  it('leaves out the desk of a category that is archived or not forwarded, and names one that only replies', () => {
    const quiet = overview();
    quiet.editable.routing.behaviour.EXIM!.forward = false;
    quiet.editable.categories.definitions.JOB!.active = false;
    const stats = overviewStats(quiet, ['EXIM', 'JOB', 'HR'].map((routing_key) => destination({ routing_key, usable_pic_count: 0 })));
    assert.deepEqual(stats.unstaffedDestinations.map((desk) => desk.routing_key), ['HR']);
    assert.deepEqual(stats.replyWithoutForward, ['EXIM']);
  });

  it('adds a category silent and before OTHERS, and takes it out with everything that names it', () => {
    const policy = overview().editable;
    addCategory(policy, { code: 'INTERNAL_AUDIT', label: 'Internal audit', summary: 'Audit.', example: 'Kapan audit?' });
    assert.deepEqual(Object.keys(policy.categories.definitions).slice(-2), ['INTERNAL_AUDIT', 'OTHERS']);
    assert.deepEqual(policy.routing.behaviour.INTERNAL_AUDIT, { auto_reply: false, include_pic_contact: false, forward: true, reply_mode: 'ai', confidential: false, resolvable: false });

    policy.routing.pic_category.EXIM = 'INTERNAL_AUDIT';
    removeCategory(policy, 'INTERNAL_AUDIT');
    assert.equal(policy.categories.definitions.INTERNAL_AUDIT, undefined);
    assert.equal(policy.routing.pic_category.EXIM, 'EXIM');
    assert.deepEqual(policy.categories.remove, ['INTERNAL_AUDIT']);
    assert.equal(policy.categories.discriminators.length, 1);
  });

  it('refuses a code the server would refuse', () => {
    assert.equal(reportsGoToAudit({ HR: { active: true } }), false);
    assert.equal(reportsGoToAudit({ INTERNAL_AUDIT: { active: false } }), false);
    assert.equal(reportsGoToAudit({ INTERNAL_AUDIT: { active: true } }), true);
    assert.equal(toCategoryCode('Internal audit'), 'INTERNAL_AUDIT');
    assert.equal(categoryCodeProblem('INTERNAL_AUDIT', CODES), null);
    assert.match(categoryCodeProblem('JOB_FAIR', CODES) ?? '', /share teams/);
    assert.match(categoryCodeProblem('GENERAL', CODES) ?? '', /reserved/);
    assert.match(categoryCodeProblem('HR', CODES) ?? '', /already exists/);
    assert.match(categoryCodeProblem('A', CODES) ?? '', /2 to 40/);
  });

  it('surfaces a degraded runtime', () => {
    const stats = overviewStats(overview({ active: { ...overview().active, degraded_reason: 'v7 tidak valid' } }), []);
    assert.equal(stats.degradedReason, 'v7 tidak valid');
  });
});

describe('product group list', () => {
  const groups = [
    { code: 'DOORS', label: 'Pintu & Kusen', routing_key: 'SALES_DOORS', active: true },
    { code: 'PLYWOOD_LVL', label: 'Plywood & LVL', routing_key: 'SALES_PLYWOOD_LVL', active: true },
    { code: 'MILLWORK', label: 'Millwork', routing_key: 'SALES_MILLWORK', active: false },
  ] as never as Parameters<typeof filterProductGroups>[0];
  const staffing = { SALES_DOORS: 2, SALES_PLYWOOD_LVL: 0, SALES_MILLWORK: 0 };
  const codes = (result: ReturnType<typeof filterProductGroups>) => result.map((group) => group.code);

  it('shows everything by default', () => {
    assert.equal(filterProductGroups(groups, { filter: 'all', search: '', staffing }).length, 3);
  });

  it('separates active from archived', () => {
    assert.deepEqual(codes(filterProductGroups(groups, { filter: 'active', search: '', staffing })), ['DOORS', 'PLYWOOD_LVL']);
    assert.deepEqual(codes(filterProductGroups(groups, { filter: 'archived', search: '', staffing })), ['MILLWORK']);
  });

  it('finds the active groups that would silently fall back to General Sales', () => {
    // MILLWORK is unstaffed too, but archived — it is not receiving anything to fall back.
    assert.deepEqual(codes(filterProductGroups(groups, { filter: 'unstaffed', search: '', staffing })), ['PLYWOOD_LVL']);
  });

  it('searches by business name and by code', () => {
    assert.deepEqual(codes(filterProductGroups(groups, { filter: 'all', search: 'pintu', staffing })), ['DOORS']);
    assert.deepEqual(codes(filterProductGroups(groups, { filter: 'all', search: 'PLYWOOD', staffing })), ['PLYWOOD_LVL']);
  });
});

describe('product destination state', () => {
  it('warns that an unstaffed active group falls back to General Sales', () => {
    const state = productDestinationState({ active: true, routingKey: 'SALES_DOORS', staffing: {} });
    assert.equal(state.tone, 'warning');
    assert.match(state.detail, /go to General sales/);
  });

  it('names the primary and the backups', () => {
    assert.match(productDestinationState({ active: true, routingKey: 'X', staffing: { X: 1 } }).detail, /no backup/);
    assert.match(productDestinationState({ active: true, routingKey: 'X', staffing: { X: 3 } }).detail, /2 backups/);
  });

  it('says an archived group falls back too', () => {
    const state = productDestinationState({ active: false, routingKey: 'X', staffing: { X: 5 } });
    assert.equal(state.label, 'Archived');
    assert.match(state.detail, /General sales/);
  });
});

describe('product code derivation', () => {
  it('turns a business name into a stable upper-snake code', () => {
    assert.equal(toProductCode('Lampu Rotan'), 'LAMPU_ROTAN');
    assert.equal(toProductCode('  Pintu & Kusen  '), 'PINTU_KUSEN');
    assert.equal(toProductCode('Lantai Truk / Trailer'), 'LANTAI_TRUK_TRAILER');
  });

  it('strips accents rather than dropping the letters', () => {
    assert.equal(toProductCode('Ekspor–Impor'), 'EKSPOR_IMPOR');
  });

  it('returns nothing for a name with no usable characters', () => {
    assert.equal(toProductCode('   '), '');
    assert.equal(toProductCode('!!!'), '');
  });
});

describe('unsaved changes', () => {
  const clean = { policyDirty: false, note: '', sentNote: '' };

  it('is clean when nothing has been touched', () => {
    assert.deepEqual(unsavedChangesFor(clean), { dirty: false, reasons: [] });
  });

  it('flags edited policy', () => {
    const result = unsavedChangesFor({ ...clean, policyDirty: true });
    assert.equal(result.dirty, true);
    assert.deepEqual(result.reasons, ['policy']);
  });

  it('flags a note the server has not seen yet', () => {
    const result = unsavedChangesFor({ ...clean, note: 'perbarui balasan Sales' });
    assert.equal(result.dirty, true);
    assert.deepEqual(result.reasons, ['note']);
  });

  // The note box is not cleared by a save, so comparing against "" would prompt forever.
  it('treats a note that was already sent as saved', () => {
    const sent = { ...clean, note: 'perbarui balasan Sales', sentNote: 'perbarui balasan Sales' };
    assert.equal(unsavedChangesFor(sent).dirty, false);
  });

  it('flags a note edited again after being sent', () => {
    const result = unsavedChangesFor({ ...clean, note: 'versi kedua', sentNote: 'versi pertama' });
    assert.deepEqual(result.reasons, ['note']);
  });

  it('ignores whitespace-only differences in the note', () => {
    assert.equal(unsavedChangesFor({ ...clean, note: '  catatan ', sentNote: 'catatan' }).dirty, false);
    assert.equal(unsavedChangesFor({ ...clean, note: '   ', sentNote: '' }).dirty, false);
  });

  it('reports both reasons when policy and note are unsaved', () => {
    const result = unsavedChangesFor({ policyDirty: true, note: 'catatan', sentNote: '' });
    assert.deepEqual(result.reasons, ['policy', 'note']);
  });

  it('names what is at stake in the dialog', () => {
    assert.match(unsavedChangesMessage(['policy']), /rule changes/);
    assert.match(unsavedChangesMessage(['note']), /^The note/);
    assert.match(unsavedChangesMessage(['policy', 'note']), /rule changes and the note/);
  });
});

describe('navigation blocking', () => {
  it('never blocks when there is nothing unsaved', () => {
    assert.equal(shouldBlockNavigation({ dirty: false, currentPathname: '/rules', nextPathname: '/settings' }), false);
  });

  it('blocks a sidebar link away from the page', () => {
    assert.equal(shouldBlockNavigation({ dirty: true, currentPathname: '/rules', nextPathname: '/settings' }), true);
  });

  it('blocks going back to the dashboard', () => {
    assert.equal(shouldBlockNavigation({ dirty: true, currentPathname: '/rules', nextPathname: '/' }), true);
  });

  // Tabs and editor sections stay on /rules; prompting there would be a prompt with nothing behind it.
  it('does not block a navigation that stays on the same route', () => {
    assert.equal(shouldBlockNavigation({ dirty: true, currentPathname: '/rules', nextPathname: '/rules' }), false);
  });
});

describe('validation in plain words', () => {
  const issue = (path: string) => ({ path, message: 'Required' }) as ValidationIssue;

  it('rewords what the validator says and leaves real sentences alone', () => {
    assert.equal(plainMessage('String must contain at least 1 character(s)'), 'Fill this in.');
    assert.equal(plainMessage('String must contain at most 480 character(s)'), 'Use at most 480 characters.');
    assert.equal(plainMessage('Number must be greater than or equal to 0'), 'Use 0 or more.');
    assert.equal(plainMessage('A reply needs {career_link}.'), 'A reply needs {career_link}.');
  });

  it('names the category and the question', () => {
    assert.equal(issuePlace(issue('sales_intake.checklists.INTERNAL_AUDIT.fields.0.label'), ['HR', 'INTERNAL_AUDIT']), 'INTERNAL_AUDIT, question 1');
  });

  it('drops the empty lines of a list and nothing else', () => {
    assert.deepEqual(withoutBlankLines({ includes: ['a', ' ', 'b '], note: '', nested: [{ list: [''] }] }), { includes: ['a', 'b'], note: '', nested: [{ list: [] }] });
  });
});
