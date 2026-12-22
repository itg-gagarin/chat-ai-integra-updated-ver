import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  discriminatorLine, formPayload, formProblems, initialForm, needsTest, pairLabel, suggestionState, targetLabel, type Suggestion,
} from './label-suggestions.ts';

const suggestion = (patch: Partial<Suggestion> = {}): Suggestion => ({
  id: 'abcdef0123456789', key: 'SALES|>OTHERS|spam', ai: { category: 'SALES', others_reason: null }, human: { category: 'OTHERS', others_reason: 'spam' },
  count: 3, status: 'open', hidden: false, new_since_action: 0, wording: null, draft_version: null, acted_by_email: null, acted_at: null,
  notes: ['loan advert'],
  representatives: [{ correction_id: 'c1', text: 'Pinjaman cepat cair', language: 'id' }, { correction_id: 'c2', text: 'Fast loans', language: 'en' }],
  proposes: { definition: 'OTHERS', discriminator: { pair: ['SALES', 'OTHERS'], exists: true } },
  evaluation: null, ...patch,
});

describe('a suggestion card', () => {
  it('names the pair in words', () => {
    assert.equal(pairLabel(suggestion()), 'SALES → OTHERS / Spam or unrelated pitch');
  });

  it('starts from the representative texts, all ticked, and the stored wording', () => {
    const form = initialForm(suggestion({ wording: { why: 'Loan adverts are spam.', test: 'Selling money?', source: 'model', generated_at: '' } }));
    assert.deepEqual(form.examples.map((example) => [example.text, example.include]), [['Pinjaman cepat cair', true], ['Fast loans', true]]);
    assert.equal(form.why, 'Loan adverts are spam.');
    assert.equal(initialForm(suggestion()).why, '');
  });

  it('asks for a test question only to create a discriminator the policy does not have', () => {
    assert.equal(needsTest(suggestion()), false);
    assert.equal(needsTest(suggestion({ proposes: { definition: 'EXIM', discriminator: { pair: ['JOB', 'EXIM'], exists: false } } })), true);
    assert.equal(needsTest(suggestion({ proposes: { definition: 'OTHERS', discriminator: null } })), false);
  });

  it('sends the ticked, edited examples only, and the test only when it is used', () => {
    const form = initialForm(suggestion());
    form.examples[1]!.include = false;
    form.examples[0]!.text = '  Pinjaman cepat cair tanpa nama  ';
    form.why = ' A loan advert is spam. ';
    form.test = 'Selling money?';
    assert.deepEqual(formPayload(form, suggestion()), {
      examples: [{ correction_id: 'c1', text: 'Pinjaman cepat cair tanpa nama', language: 'id' }], why: 'A loan advert is spam.',
    });
    const fresh = suggestion({ proposes: { definition: 'EXIM', discriminator: { pair: ['JOB', 'EXIM'], exists: false } } });
    assert.equal(formPayload(form, fresh).test, 'Selling money?');
  });

  it('says what is missing before anything is sent', () => {
    const form = initialForm(suggestion());
    assert.deepEqual(formProblems(form), ['Write why these messages belong where staff put them, or draft the wording.']);
    form.why = 'x';
    form.examples.forEach((example) => { example.include = false; });
    assert.deepEqual(formProblems(form), ['Tick at least one example.']);
    form.examples[0]!.include = true;
    form.examples[0]!.text = 'x'.repeat(601);
    assert.deepEqual(formProblems(form), ['Keep each example to 600 characters.']);
  });

  it('shows what was decided, and how many corrections joined since', () => {
    assert.equal(suggestionState(suggestion()), null);
    assert.deepEqual(suggestionState(suggestion({ status: 'added', draft_version: 41 })), { label: 'Added to draft v41', tone: 'emerald' });
    assert.deepEqual(suggestionState(suggestion({ status: 'dismissed', new_since_action: 2 })), { label: 'Dismissed · 2 new since', tone: 'neutral' });
  });
});

describe('the preview', () => {
  it('names the draft it writes to, and what happens to the discriminator', () => {
    assert.equal(targetLabel({ kind: 'draft', version: 37 }), 'Adds to the open draft v37.');
    assert.equal(targetLabel({ kind: 'new_draft', from_version: 29 }), 'Creates a new draft from the live policy v29. Nothing is published.');
    assert.equal(discriminatorLine({ discriminator: { pair: ['SALES', 'OTHERS'], mode: 'append', test: '', examples: [{ text: 'a', language: 'id', why: 'x' }] }, discriminator_note: null }),
      'SALES vs OTHERS discriminator: 1 example added to the existing one.');
    assert.equal(discriminatorLine({ discriminator: null, discriminator_note: 'needs a test' }), 'needs a test');
  });
});
