import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { copyProblem, moved, questionKey, rulesProblems, sameRules, type EmailRules } from './email-rules.ts';

const question = (key: string) => ({ key, label: key, ask: { id: key, en: key }, on: true });
const rules = (patch: Partial<EmailRules> = {}): EmailRules => ({
  language: 'id_or_en', wording: 'ai', max_replies: 3, idle_hours: 24, stop_after_staff: true, cc: [], sorting: '', guidance: '',
  project: { on: true, description: '', cc: [] }, complaint: { questions: [question('po')], guidance: '' },
  categories: { SALES: { flow: 'collect', signature: '', cc: [], cc_pic: true, guidance: '', questions: [question('items'), question('moq')] } }, ...patch,
});

describe('the email rules form', () => {
  it('names a new question so its answers can be stored, never twice', () => {
    assert.equal(questionKey('Delivery address', []), 'delivery_address');
    assert.equal(questionKey('2nd MOQ?', ['nd_moq']), 'nd_moq_2');
    assert.equal(questionKey('颜色', []), 'question');
    for (const label of ['Ä'.repeat(50), 'a '.repeat(60), '__x__']) assert.match(questionKey(label, []), /^[a-z][a-z0-9_]{0,39}$/);
  });
  it('checks copies, numbers and questions as the server does', () => {
    assert.equal(copyProblem(' Sales@Integra.Test ', []), null);
    assert.match(copyProblem('sales@integra.test', ['sales@integra.test']) ?? '', /Already/);
    assert.match(copyProblem('sales', []) ?? '', /not a valid/);
    assert.deepEqual(rulesProblems(rules()), {});
    assert.deepEqual(Object.keys(rulesProblems(rules({
      max_replies: 0, idle_hours: Number.NaN, complaint: { guidance: '', questions: [{ ...question('po'), ask: { id: ' ', en: 'x' } }] },
    }))), ['max_replies', 'idle_hours', 'COMPLAINT']);
  });
  it('sees a changed order of questions, not of categories', () => {
    assert.deepEqual(moved([1, 2, 3], 2, 0), [3, 1, 2]);
    assert.deepEqual(moved([1, 2], 0, -1), [1, 2]);
    const sales = rules().categories.SALES!;
    assert.ok(sameRules(rules({ categories: { A: sales, B: sales } }), rules({ categories: { B: sales, A: sales } })));
    assert.ok(!sameRules(rules(), rules({ categories: { SALES: { ...sales, questions: moved(sales.questions, 0, 1) } } })));
  });
});
