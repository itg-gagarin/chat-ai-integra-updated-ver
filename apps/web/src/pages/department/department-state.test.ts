import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EditablePolicy } from '../rules-policy.types';
import { departmentProblem, departmentSlice } from './department-state.ts';

const text = (id: string) => ({ id, en: id, zh: id });
const policy = (): EditablePolicy => ({
  categories: { scope_policy: '', definitions: {
    HR: { label: 'HR', summary: 'Staff matters', includes: ['Leave', '  ', ''], excludes: [], examples: [] },
    SALES: { label: 'Sales', summary: 'Buyers', includes: [], excludes: [], examples: [] },
  } },
  routing: { behaviour: { HR: { resolvable: true }, SALES: { resolvable: false } } },
  response_policy: { shared_guidance: '', misconduct_report: text('Received'), categories: { HR: { auto_reply: true }, SALES: { auto_reply: true } } },
  sales_intake: { enabled: true, messages: { opening: text('Hi') }, fields: [{ key: 'size' }], max_turns: 3,
    checklists: { HR: { enabled: true, fields: [{ key: 'nik', label: 'NIK', questions: text('What is your NIK?') }] } } },
} as unknown as EditablePolicy);

describe('what a department saves', () => {
  it('sends its own part only, without the emptied shared texts or blank lines', () => {
    const slice = JSON.parse(JSON.stringify(departmentSlice({ code: 'HR', policy: policy(), owns_misconduct: false })));
    assert.deepEqual(Object.keys(slice.categories), ['definitions']);
    assert.deepEqual(Object.keys(slice.categories.definitions), ['HR']);
    assert.deepEqual(slice.categories.definitions.HR.includes, ['Leave']);
    assert.deepEqual(Object.keys(slice.routing.behaviour), ['HR']);
    assert.deepEqual(Object.keys(slice.response_policy), ['categories']);
    assert.deepEqual(Object.keys(slice.response_policy.categories), ['HR']);
    assert.deepEqual(Object.keys(slice.sales_intake), ['checklists']);
  });

  it('adds the misconduct reply for its owner, and the intake for Sales without its limits', () => {
    assert.ok('misconduct_report' in departmentSlice({ code: 'HR', policy: policy(), owns_misconduct: true }).response_policy);
    const sales = departmentSlice({ code: 'SALES', policy: policy(), owns_misconduct: false }) as { sales_intake: object };
    assert.deepEqual(Object.keys(sales.sales_intake).sort(), ['enabled', 'fields', 'messages']);
  });

  it('says what is still missing', () => {
    const edited = policy();
    assert.equal(departmentProblem({ code: 'HR', policy: edited }), null);
    edited.sales_intake!.checklists.HR!.fields[0]!.questions.en = '';
    assert.equal(departmentProblem({ code: 'HR', policy: edited }), null);
    edited.sales_intake!.checklists.HR!.fields[0]!.questions.id = ' ';
    assert.match(departmentProblem({ code: 'HR', policy: edited }) ?? '', /Question 1/);
    edited.sales_intake!.checklists.HR!.fields = [];
    assert.match(departmentProblem({ code: 'HR', policy: edited }) ?? '', /Add a question/);
    edited.categories.definitions.HR!.summary = '';
    assert.match(departmentProblem({ code: 'HR', policy: edited }) ?? '', /description/);
  });
});
