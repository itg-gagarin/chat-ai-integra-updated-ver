import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isQuietFollowUp, type ManualLabel } from '../conversation-thread.ts';
import {
  OTHERS_REASON_CHOICES, aiLabelText, aiSaid, canCorrect, canLabelMessages, canReviewLabels, correctionStatusLabel, initialLabelForm, labelFormProblems, labelPayload, labelledBy, labellerName, othersReasonName, labelText, examplesUsedLabel,
} from './manual-label.ts';

const manual = (patch: Partial<ManualLabel> = {}): ManualLabel => ({
  correction_id: 'lc-1', status: 'pending', note: null, labelled_at: '2026-11-04T03:30:00.000Z',
  labelled_by: { id: 'admin-1', name: 'Sari', email: 'sari@example.test' },
  ai: { category: 'OTHERS', others_reason: 'unclear', product_category: null, confidence: 'low', label_source: 'classifier' },
  ...patch,
});

describe('who may correct a label', () => {
  it('is a super admin only, as the API enforces', () => {
    assert.equal(canLabelMessages('SUPER_ADMIN'), true);
    for (const role of ['DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST']) assert.equal(canLabelMessages(role), true);
    for (const role of ['VIEWER', undefined, null]) assert.equal(canLabelMessages(role), false);
    for (const role of ['DEPARTMENT_ADMIN', 'ANALYST', 'VIEWER', undefined]) assert.equal(canReviewLabels(role), false);
    assert.equal(canReviewLabels('SUPER_ADMIN'), true);
  });

  it('is offered on a classified customer message only', () => {
    const categorization = { category: 'OTHERS' } as never;
    assert.equal(canCorrect({ direction: 'INBOUND', role: 'USER', categorization }), true);
    assert.equal(canCorrect({ direction: 'INBOUND', role: 'USER', categorization: null }), false);
    assert.equal(canCorrect({ direction: 'OUTBOUND', role: 'ASSISTANT', categorization }), false);
  });
});

describe('the Correct label form', () => {
  it('starts from the label the message has now', () => {
    assert.deepEqual(initialLabelForm({ category: 'OTHERS', others_reason: 'unclear', product_category: null }),
      { category: 'OTHERS', others_reason: 'unclear', product_category: '', note: '' });
    assert.deepEqual(initialLabelForm({ category: 'OTHERS', others_reason: 'unclear', product_category: null, label_source: 'classifier', manual_label: null }),
      { category: 'OTHERS', others_reason: 'unclear', product_category: '', note: '' });
    assert.deepEqual(initialLabelForm({ category: 'SALES', others_reason: null, product_category: 'DOORS' }),
      { category: 'SALES', others_reason: '', product_category: 'DOORS', note: '' });
  });

  it('reopens a manually labelled message on its current manual label, note included', () => {
    assert.deepEqual(initialLabelForm({
      category: 'OTHERS', others_reason: 'spam', product_category: null, label_source: 'manual', manual_label: manual({ note: 'a vendor pitch' }),
    }), { category: 'OTHERS', others_reason: 'spam', product_category: '', note: 'a vendor pitch' });
    assert.deepEqual(initialLabelForm({
      category: 'SALES', others_reason: null, product_category: 'DOORS', label_source: 'manual', manual_label: manual({ note: 'wants doors' }),
    }), { category: 'SALES', others_reason: '', product_category: 'DOORS', note: 'wants doors' });
    // Saving that form again sends the same note back.
    assert.equal(labelPayload(initialLabelForm({
      category: 'HR', others_reason: null, product_category: null, label_source: 'manual', manual_label: manual({ note: 'keep me' }),
    })).note, 'keep me');
  });

  it('needs a reason for OTHERS and a note within 500 characters', () => {
    assert.deepEqual(labelFormProblems({ category: 'OTHERS', others_reason: '', product_category: '', note: '' }),
      { others_reason: 'Choose why this message is OTHERS.' });
    assert.ok(labelFormProblems({ category: 'HR', others_reason: '', product_category: '', note: 'x'.repeat(501) }).note);
    assert.deepEqual(labelFormProblems({ category: 'HR', others_reason: '', product_category: '', note: 'x'.repeat(500) }), {});
    assert.ok(labelFormProblems({ category: '', others_reason: '', product_category: '', note: '' }).category);
  });

  it('sends the reason only with OTHERS and the product group only with SALES', () => {
    assert.deepEqual(labelPayload({ category: 'SUPPLIER', others_reason: 'spam', product_category: 'DOORS', note: '  a vendor  ' }),
      { category: 'SUPPLIER', others_reason: null, product_category: null, note: 'a vendor' });
    assert.deepEqual(labelPayload({ category: 'SALES', others_reason: 'spam', product_category: 'DOORS', note: '' }),
      { category: 'SALES', others_reason: null, product_category: 'DOORS', note: null });
    assert.deepEqual(labelPayload({ category: 'OTHERS', others_reason: 'spam', product_category: '', note: '' }),
      { category: 'OTHERS', others_reason: 'spam', product_category: null, note: null });
  });

  it('offers the six OTHERS reasons by their stored codes', () => {
    assert.deepEqual(OTHERS_REASON_CHOICES.map((choice) => choice.value), ['out_of_scope', 'spam', 'greeting', 'media_no_caption', 'admin', 'unclear']);
  });

  it('writes any label the same way, and counts the examples a message used', () => {
    assert.equal(labelText({ category: 'OTHERS', others_reason: 'spam', product_category: null }), 'OTHERS / Spam or unrelated pitch');
    assert.equal(labelText({ category: 'SALES', product_category: 'DOORS' }), 'SALES / DOORS');
    assert.equal(labelText({ category: 'HR' }), 'HR');
    assert.equal(examplesUsedLabel(1), 'Used 1 labelled example');
    assert.equal(examplesUsedLabel(2), 'Used 2 labelled examples');
  });

  it('names a reason code in words, and leaves an unknown code as it is', () => {
    assert.equal(othersReasonName('media_no_caption'), 'File with no caption');
    assert.equal(othersReasonName('spam'), 'Spam or unrelated pitch');
    assert.equal(othersReasonName('something_new'), 'something_new');
  });
});

describe('the marker on a relabelled message', () => {
  it('names who labelled it', () => {
    assert.equal(labelledBy(manual()), 'Labelled by Sari');
    assert.equal(labelledBy(manual({ labelled_by: { id: null, name: null, email: 'sari@example.test' } })), 'Labelled by sari@example.test');
    assert.equal(labelledBy(manual({ labelled_by: { id: null, name: null, email: null } })), 'Labelled by an admin');
    assert.equal(labellerName(manual()), 'Sari');
  });

  it('says what the AI had said', () => {
    assert.equal(aiSaid(manual()), 'AI said OTHERS / Unclear');
    assert.equal(aiSaid(manual({ ai: { category: 'OTHERS', others_reason: 'media_no_caption', product_category: null, confidence: 'low', label_source: 'classifier' } })),
      'AI said OTHERS / File with no caption');
    assert.equal(aiSaid(manual({ ai: { category: 'SALES', others_reason: null, product_category: 'DOORS', confidence: 'high', label_source: 'classifier' } })), 'AI said SALES / DOORS');
    assert.equal(aiSaid(manual({ ai: { category: 'HR', others_reason: null, product_category: null, confidence: 'medium', label_source: 'classifier' } })), 'AI said HR');
    assert.equal(aiLabelText(manual()), 'OTHERS / Unclear');
  });

  it('reads the review status as a short noun', () => {
    assert.equal(correctionStatusLabel('pending'), 'Pending review');
    assert.equal(correctionStatusLabel('approved'), 'Approved');
  });
});

describe('a relabelled quiet follow-up', () => {
  it('is still a quiet follow-up, because the label is all that changed', () => {
    const fromConversation = manual({ ai: { category: 'SALES', others_reason: null, product_category: null, confidence: 'high', label_source: 'conversation' } });
    assert.equal(isQuietFollowUp({ label_source: 'manual', forward_status: 'SKIPPED', manual_label: fromConversation }), true);
    assert.equal(isQuietFollowUp({ label_source: 'manual', forward_status: 'SKIPPED', manual_label: manual() }), false);
  });
});
