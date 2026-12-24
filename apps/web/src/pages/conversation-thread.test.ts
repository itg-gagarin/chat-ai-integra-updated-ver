import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  alertReasonLabel, attentionNotes, forwardProblem, canResendForward, categoryChanges, categoryTone, clarifiedBy, contactInitials, escalatedBy, forwardReasonLabel, deliveryPresentation, describeContent, heldLine, fileLink, flagLabel, forwardAttention, handoverReasonLabel, inboundEvents,
  inlineMedia, intakeFieldLabel, isQuietFollowUp, isSessionStatus, lastMessagePreview, latestDelivery, messageKind, newestCategorized, othersReasonLabel,
  pipelineLabel, pipelineTone, sessionPresentation, shortTime,
  type MessageContent, type ThreadCategorization, type ThreadDelivery, type ThreadMessage,
} from './conversation-thread.ts';

/**
 * The thread view's decisions, tested without a DOM (the web package has none). Rendering itself
 * is verified in the browser.
 */

const delivery = (overrides: Partial<ThreadDelivery> = {}): ThreadDelivery => ({
  id: 'd1', kind: 'AUTO_REPLY', status: 'SENT', attempted_at: '2026-09-01T08:01:00Z', last_ack_at: null,
  gateway_tracked: true, target_name: null, error: null, ...overrides,
});

const categorization = (overrides: Partial<ThreadCategorization> = {}): ThreadCategorization => ({
  category: 'SALES', confidence: 'high', language: 'id', has_cv: false, needs_manual_review: false, summary: null,
  routing_key: 'SALES', product_category: null, pic_name: 'Sales Desk', pic_category: 'SALES',
  auto_reply_status: 'PENDING', forward_status: 'PENDING', classified_at: null, auto_replied_at: null, forwarded_at: null,
  ...overrides,
});

const inbound = (overrides: Partial<ThreadMessage> = {}): ThreadMessage => ({
  id: 'in-1', created_at: '2026-09-01T08:00:00Z', direction: 'INBOUND', role: 'USER', message_type: 'text',
  content: { type: 'text', text: 'hi', mime_type: null, has_media: false }, detected_language: null, classification: null,
  reply_to_message_id: null, categorization: null, deliveries: [], ...overrides,
});

describe('messageKind', () => {
  it('separates customer messages, AI auto-replies, and everything else', () => {
    assert.equal(messageKind({ direction: 'INBOUND', role: 'USER' }), 'customer');
    assert.equal(messageKind({ direction: 'OUTBOUND', role: 'ASSISTANT' }), 'assistant');
    assert.equal(messageKind({ direction: 'OUTBOUND', role: 'SYSTEM' }), 'system');
    assert.equal(messageKind({ direction: 'INBOUND', role: 'TOOL' }), 'system');
  });
});

describe('fileLink', () => {
  const content = (file_link: string | null | undefined) => ({ type: 'image', text: null, mime_type: null, has_media: true, file_link });
  it('offers an https link the API cleared', () => {
    assert.equal(fileLink(content('https://chat.api.co.id/uploads/media/abc.jpg')), 'https://chat.api.co.id/uploads/media/abc.jpg');
  });
  it('refuses anything that is not an https URL', () => {
    for (const value of ['javascript:alert(1)', 'http://chat.api.co.id/a.jpg', 'not a url', '', null, undefined]) assert.equal(fileLink(content(value)), null);
    assert.equal(fileLink(null), null);
  });
});

describe('inlineMedia', () => {
  // Made-up links: no test loads a file.
  const link = 'https://media.example.test/uploads/a.jpg';
  const content = (over: Partial<MessageContent>): MessageContent => ({ type: 'image', text: null, mime_type: 'image/jpeg', has_media: true, file_link: link, ...over });

  it('shows an image inline when its link is cleared', () => {
    assert.deepEqual(inlineMedia(content({}), 'image'), { kind: 'image', src: link, alt: 'Image from the customer' });
  });

  it('treats any image/ MIME type as an image, whatever the type says', () => {
    assert.equal(inlineMedia(content({ type: 'document', mime_type: 'image/png' }), 'document')?.kind, 'image');
    assert.equal(inlineMedia(content({ type: null, mime_type: ' Image/WEBP ' }), null)?.kind, 'image');
    assert.equal(inlineMedia(content({ type: null, mime_type: null }), 'image')?.kind, 'image');
  });

  it('keeps the chip for every other file', () => {
    const others: Array<[string, string | null]> = [
      ['document', 'application/pdf'], ['document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      ['video', 'video/mp4'], ['audio', 'audio/ogg'], ['location', null], ['text', null],
    ];
    for (const [type, mime_type] of others) assert.equal(inlineMedia(content({ type, mime_type }), type), null, `${type} ${mime_type}`);
  });

  it('needs a cleared https link, the same rule as Open file', () => {
    for (const file_link of [null, undefined, '', 'http://media.example.test/a.jpg', 'javascript:alert(1)', 'data:image/png;base64,AAAA']) {
      assert.equal(inlineMedia(content({ file_link }), 'image'), null);
      assert.equal(inlineMedia(content({ type: 'sticker', mime_type: 'image/webp', file_link }), 'sticker'), null);
    }
    assert.equal(inlineMedia(null, 'image'), null);
  });

  it('uses the caption as alt text, shortened when long', () => {
    assert.equal(inlineMedia(content({ text: '  Foto\n produk  ' }), 'image')?.alt, 'Foto produk');
    assert.equal(inlineMedia(content({ text: '   ' }), 'image')?.alt, 'Image from the customer');
    const alt = inlineMedia(content({ text: 'x'.repeat(500) }), 'image')!.alt;
    assert.equal(alt.length, 140);
    assert.ok(alt.endsWith('…'));
  });

  it('shows a sticker inline with its own alt text', () => {
    assert.deepEqual(inlineMedia(content({ type: 'sticker', mime_type: 'image/webp', text: 'ignored' }), 'sticker'),
      { kind: 'sticker', src: link, alt: 'Sticker from the customer' });
    assert.equal(inlineMedia(content({ type: null, mime_type: 'image/webp' }), 'sticker')?.kind, 'sticker');
  });
});

describe('describeContent', () => {
  it('names the file and labels a sticker', () => {
    assert.deepEqual(
      describeContent({ type: 'document', text: 'CV saya', mime_type: 'application/pdf', has_media: true, filename: 'CV_Budi.pdf', file_link: null }, 'document'),
      { text: 'CV saya', attachment: 'Document · CV_Budi.pdf · application/pdf' },
    );
    assert.deepEqual(describeContent(null, 'sticker'), { text: null, attachment: 'Sticker' });
  });

  it('shows text as text', () => {
    assert.deepEqual(describeContent({ type: 'text', text: 'Halo', mime_type: null, has_media: false }, 'text'), { text: 'Halo', attachment: null });
  });

  it('describes media by type and MIME type only', () => {
    assert.deepEqual(describeContent({ type: 'document', text: null, mime_type: 'application/pdf', has_media: true }, 'document'), { text: null, attachment: 'Document · application/pdf' });
    assert.deepEqual(describeContent({ type: 'image', text: 'caption', mime_type: null, has_media: false }, 'image'), { text: 'caption', attachment: 'Image' });
  });

  it('falls back safely for unknown or missing content', () => {
    assert.deepEqual(describeContent(null, 'reaction'), { text: null, attachment: 'Attachment (reaction)' });
    assert.deepEqual(describeContent({ type: null, text: '  ', mime_type: null, has_media: false }, null), { text: null, attachment: null });
  });
});

describe('deliveryPresentation', () => {
  it('treats a missing attempt as unavailable, never as a failure', () => {
    const state = deliveryPresentation(undefined);
    assert.equal(state.label, 'No delivery record');
    assert.equal(state.tone, 'neutral');
  });

  it('distinguishes gateway acceptance from delivered, read, and failed', () => {
    assert.equal(deliveryPresentation(delivery({ status: 'SENT' })).tone, 'commit');
    assert.equal(deliveryPresentation(delivery({ status: 'DELIVERED' })).label, 'Delivered');
    assert.equal(deliveryPresentation(delivery({ status: 'READ' })).label, 'Read');
    assert.equal(deliveryPresentation(delivery({ status: 'FAILED' })).tone, 'red');
  });

  it('explains when receipts can never arrive for a send', () => {
    assert.match(deliveryPresentation(delivery({ status: 'SENT', gateway_tracked: false })).hint!, /cannot be matched/);
    assert.match(deliveryPresentation(delivery({ status: 'SENT', gateway_tracked: true })).hint!, /No delivered or read receipt/);
  });
});

describe('latestDelivery', () => {
  it('picks the most recent attempt of the requested kind', () => {
    const picked = latestDelivery([
      delivery({ id: 'old', attempted_at: '2026-09-01T08:00:00Z' }),
      delivery({ id: 'forward', kind: 'PIC_FORWARD', attempted_at: '2026-09-01T09:00:00Z' }),
      delivery({ id: 'new', attempted_at: '2026-09-01T08:30:00Z' }),
    ], ['AUTO_REPLY']);
    assert.equal(picked?.id, 'new');
    assert.equal(latestDelivery([], ['AUTO_REPLY']), undefined);
  });
});

describe('attentionNotes', () => {
  const row = { forward_status: 'SENT', auto_reply_status: 'SENT', needs_manual_review: false, unclassified_newer_inbound: 0 };
  const labels = (patch: Partial<typeof row>) => attentionNotes({ ...row, ...patch }).map((note) => note.label);
  it('is empty when all went as it should, held back on purpose included', () => {
    assert.deepEqual(labels({}), []);
    assert.deepEqual(labels({ forward_status: 'WITHHELD', auto_reply_status: 'SKIPPED' }), []);
  });
  it('names each thing somebody should look at', () => {
    assert.deepEqual(labels({ forward_status: 'UNROUTED', auto_reply_status: 'FAILED', needs_manual_review: true, unclassified_newer_inbound: 2 }),
      ['Not forwarded', 'Reply failed', 'Needs review', '2 not sorted']);
  });
});

describe('forwardProblem', () => {
  it('tells a forward held back on purpose from one that failed', () => {
    assert.equal(forwardProblem('SKIPPED', true), 'Not forwarded, on purpose');
    assert.match(forwardProblem('UNROUTED', false), /no active PIC/);
    assert.match(forwardProblem('FAILED', false), /could not be delivered/);
  });
});

describe('inboundEvents', () => {
  it('turns a PIC forward attempt into an event carrying its real delivery state', () => {
    const events = inboundEvents(inbound({ deliveries: [delivery({ id: 'f', kind: 'PIC_FORWARD', status: 'FAILED', target_name: 'Sales Desk' })] }), new Set());
    assert.equal(events.length, 1);
    assert.equal(events[0]!.title, 'Not forwarded to Sales Desk');
    assert.equal(events[0]!.delivery?.status, 'FAILED');
  });

  it('says "Forwarded" only for a forward that went out', () => {
    const title = (status: string) => inboundEvents(inbound({ deliveries: [delivery({ kind: 'PIC_FORWARD', status, target_name: 'Dewi' })] }), new Set())[0]!.title;
    assert.deepEqual(['SENT', 'PENDING', 'FAILED'].map(title), ['Forwarded to Dewi', 'Forwarding to Dewi', 'Not forwarded to Dewi']);
  });

  it('shows a pipeline-reported forward without an attempt row as reported, not as a delivery', () => {
    const events = inboundEvents(inbound({ categorization: categorization({ forward_status: 'SENT' }) }), new Set());
    assert.equal(events.length, 1);
    assert.equal(events[0]!.delivery, null);
    assert.equal(events[0]!.status, 'SENT');
  });

  it('adds nothing while the pipeline outcome is still pending or skipped', () => {
    assert.deepEqual(inboundEvents(inbound({ categorization: categorization({ forward_status: 'PENDING', auto_reply_status: 'SKIPPED' }) }), new Set()), []);
  });

  it('only flags a missing auto-reply message when no stored reply answers this inbound message', () => {
    const message = inbound({ categorization: categorization({ auto_reply_status: 'SENT' }) });
    assert.equal(inboundEvents(message, new Set()).length, 1);
    assert.deepEqual(inboundEvents(message, new Set(['in-1'])), []);
  });
});

describe('small labels', () => {
  it('labels session and pipeline states', () => {
    assert.deepEqual(sessionPresentation('AI_ACTIVE'), { label: 'Active', tone: 'emerald' });
    assert.deepEqual(sessionPresentation('CLOSED'), { label: 'Closed', tone: 'neutral' });
    assert.equal(sessionPresentation('SOMETHING_ELSE').label, 'something else');
    assert.equal(pipelineTone('FAILED'), 'red');
    assert.equal(pipelineTone(null), 'neutral');
    assert.equal(pipelineTone('UNROUTED'), 'red');
    // An intake still asking its questions is expected, not stuck.
    assert.equal(pipelineTone('COLLECTING'), 'commit');
  });

  it('distinguishes an intake still collecting from one a PIC already has', () => {
    // "Collecting" must not read as an error: while an intake runs, nothing has been forwarded
    // on purpose, and the old label would have shown it as an unknown warning state.
    assert.deepEqual(sessionPresentation('INTAKE'), { label: 'Collecting details', tone: 'commit' });
    assert.deepEqual(sessionPresentation('HANDED_OVER'), { label: 'With the PIC', tone: 'emerald' });
    assert.deepEqual(sessionPresentation('CONTACT_SENT'), { label: 'Contact sent', tone: 'commit' });
  });

  it('presents a follow-up held after the PIC contact as deliberate, not as a failure', () => {
    assert.equal(isQuietFollowUp({ label_source: 'conversation', forward_status: 'SKIPPED' }), true);
    // Relayed follow-ups are labelled from the conversation too, but they were forwarded.
    assert.equal(isQuietFollowUp({ label_source: 'conversation', forward_status: 'SENT' }), false);
    assert.equal(isQuietFollowUp({ label_source: 'classifier', forward_status: 'SKIPPED' }), false);
    assert.match(forwardAttention('SKIPPED', true)!, /on purpose/);
    // An OTHERS message the routing policy keeps on the dashboard: deliberate, and resendable.
    assert.equal(canResendForward('WITHHELD'), true);
    assert.match(forwardAttention('WITHHELD')!, /on purpose/);
    assert.equal(pipelineTone('WITHHELD'), 'neutral');
    assert.match(forwardAttention('SKIPPED')!, /still asks questions/);
  });

  it('explains why an intake stopped', () => {
    assert.match(handoverReasonLabel('idle_timeout')!, /stopped replying/);
    assert.match(handoverReasonLabel('human_requested')!, /asked for a person/);
    assert.equal(handoverReasonLabel(null), null);
    assert.equal(handoverReasonLabel('something_new'), 'something new');
  });

  it('names the checklist fields', () => {
    assert.equal(intakeFieldLabel('volume_containers'), 'Volume (containers)');
    assert.equal(intakeFieldLabel('export_market'), 'Destination');
    assert.equal(intakeFieldLabel('a_new_field'), 'a new field');
  });

  it('says in plain words why an OTHERS message was filed where it was', () => {
    // The point of the reason is that "why did nobody reply to this?" stops being a question.
    assert.match(othersReasonLabel('out_of_scope')!, /told what we do supply/);
    assert.match(othersReasonLabel('spam')!, /no reply sent/);
    assert.match(othersReasonLabel('media_no_caption')!, /asked what it is for/);
    assert.equal(othersReasonLabel(null), null);
    // An unknown reason from a newer API is shown as-is rather than hidden.
    assert.equal(othersReasonLabel('something_new'), 'something_new');
  });

  it('names the warning labels', () => {
    assert.equal(flagLabel('employee_inquiry'), 'asking about an employee');
    assert.equal(flagLabel('misconduct_report'), 'misconduct report');
    assert.equal(flagLabel('repeated_chasing'), 'chasing again');
    assert.equal(flagLabel('some_new_flag'), 'some new flag');
  });

  it('offers a resend only for forwards that reached nobody', () => {
    for (const status of ['FAILED', 'UNROUTED', 'SKIPPED']) {
      assert.equal(canResendForward(status), true, status);
      assert.ok(forwardAttention(status), status);
    }
    for (const status of ['SENT', 'PENDING', null]) {
      assert.equal(canResendForward(status), false, String(status));
      assert.equal(forwardAttention(status), null, String(status));
    }
    assert.match(forwardAttention('UNROUTED')!, /no active PIC with an email on any desk/);
  });

  it('previews the last message without inventing content', () => {
    assert.equal(lastMessagePreview({ direction: 'OUTBOUND', role: 'ASSISTANT', type: 'text', text: 'Terima kasih', has_media: false }), 'AI: Terima kasih');
    assert.equal(lastMessagePreview({ direction: 'INBOUND', role: 'USER', type: 'image', text: null, has_media: true }), '[image]');
    assert.equal(lastMessagePreview(null), null);
  });
});

describe('inbox helpers', () => {
  it('labels pipeline states in sentence case and shows an unknown one as the API sent it', () => {
    assert.equal(pipelineLabel('SENT'), 'Sent');
    assert.equal(pipelineLabel('UNROUTED'), 'Unrouted');
    assert.equal(pipelineLabel(null), '—');
    assert.equal(pipelineLabel('NEW_STATE'), 'NEW_STATE');
  });

  it('colours each desk the same way everywhere, unknown ones neutral', () => {
    assert.equal(categoryTone('SALES'), 'sales');
    assert.equal(categoryTone('EXIM'), 'advance');
    assert.equal(categoryTone('OTHERS'), 'neutral');
    assert.equal(categoryTone('NEW_DESK'), 'neutral');
    assert.equal(categoryTone(null), 'neutral');
  });

  it('accepts only the session statuses the list endpoint filters on', () => {
    assert.equal(isSessionStatus('HANDED_OVER'), true);
    assert.equal(isSessionStatus('handed_over'), false);
    assert.equal(isSessionStatus(null), false);
  });

  it('shortens times to a 24-hour time today and an ISO date before that', () => {
    const now = new Date(2026, 9, 23, 15, 0);
    assert.equal(shortTime(new Date(2026, 9, 23, 9, 5).toISOString(), now), '09:05');
    assert.equal(shortTime(new Date(2026, 9, 21, 9, 5).toISOString(), now), '2026-10-21');
    assert.equal(shortTime(new Date(2025, 11, 30, 9, 5).toISOString(), now), '2025-12-30');
    assert.equal(shortTime(null, now), '—');
  });

  it('makes avatar initials from letters only', () => {
    assert.equal(contactInitials('PT Mebel Nusantara'), 'PM');
    assert.equal(contactInitials('liu'), 'L');
    assert.equal(contactInitials('+62 812 4471'), '?');
    assert.equal(contactInitials(null), '?');
  });

  it('describes the newest classified customer message, skipping replies and unclassified ones', () => {
    const classified = inbound({ id: 'a', categorization: categorization() });
    const reply = inbound({ id: 'b', direction: 'OUTBOUND', role: 'ASSISTANT', categorization: categorization() });
    const pending = inbound({ id: 'c' });
    assert.equal(newestCategorized([classified, reply, pending])?.id, 'a');
    assert.equal(newestCategorized([pending]), undefined);
  });
});

describe('a conversation an admin took over', () => {
  it('is its own session status, offered as an inbox filter', () => {
    assert.deepEqual(sessionPresentation('TAKEN_OVER'), { label: 'Taken over', tone: 'advance' });
    assert.equal(isSessionStatus('TAKEN_OVER'), true);
  });

  it('tells a dashboard reply apart from an AI reply', () => {
    assert.equal(messageKind({ direction: 'OUTBOUND', role: 'ASSISTANT', author: { kind: 'agent', name: 'Sari', email: null } }), 'agent');
    assert.equal(messageKind({ direction: 'OUTBOUND', role: 'ASSISTANT', author: null }), 'assistant');
    assert.equal(messageKind({ direction: 'OUTBOUND', role: 'ASSISTANT' }), 'assistant');
    assert.equal(lastMessagePreview({ direction: 'OUTBOUND', role: 'ASSISTANT', type: 'text', text: 'Baik pak', has_media: false, agent: true }), 'Agent: Baik pak');
    assert.equal(lastMessagePreview({ direction: 'OUTBOUND', role: 'ASSISTANT', type: 'text', text: 'Terima kasih', has_media: false }), 'AI: Terima kasih');
  });

  it('explains a forward skipped during the take over as deliberate', () => {
    assert.match(forwardAttention('SKIPPED', false, true) ?? '', /an admin had taken this conversation over/);
    assert.equal(forwardAttention('SKIPPED'), 'Not forwarded so far. While the assistant still asks questions the PIC gets everything together afterwards.');
  });
});

describe('clarifiedBy: the message that clarified an OTHERS conversation (2026-10-30)', () => {
  const refined = { inbound_message_id: 'in-2', from: 'OTHERS', to: 'SUPPLIER', others_reason: 'media_no_caption', at: '2026-10-30T03:19:00Z' };

  it('marks only that message, with the categories it moved between', () => {
    assert.deepEqual(clarifiedBy(refined, 'in-2'), { from: 'OTHERS', to: 'SUPPLIER' });
    assert.equal(clarifiedBy(refined, 'in-1'), null);
  });

  it('marks nothing in a conversation that was never clarified', () => {
    assert.equal(clarifiedBy(null, 'in-2'), null);
    assert.equal(clarifiedBy(undefined, 'in-2'), null);
  });
});

describe('alertReasonLabel', () => {
  it('has words for every reason the API raises', () => {
    for (const reason of ['quiet_complaint', 'quiet_unread', 'takeover_unanswered', 'confidential_unrouted']) assert.notEqual(alertReasonLabel(reason), reason.replace(/_/g, ' '));
    assert.equal(alertReasonLabel('something_new'), 'something new');
  });
});

describe('escalatedBy: the message whose turn handed an unclear conversation to the General PIC (2026-10-30)', () => {
  const escalated = { reason: 'unclear_escalated', asked: 2, inbound_message_id: 'in-4', at: '2026-10-30T12:06:00Z' };

  it('labels only that message, saying how many questions were asked', () => {
    assert.equal(escalatedBy(escalated, 'in-4'), 'Forwarded after 2 unanswered clarification questions');
    assert.equal(escalatedBy(escalated, 'in-3'), null);
    assert.equal(escalatedBy(null, 'in-4'), null);
  });

  it('reads one question in the singular, and an unknown reason as words', () => {
    assert.equal(forwardReasonLabel('unclear_escalated', 1), 'Forwarded after 1 unanswered clarification question');
    assert.equal(forwardReasonLabel('unclear_escalated', 0), 'Forwarded after the clarifying questions went unanswered');
    assert.equal(forwardReasonLabel('something_new'), 'something new');
    assert.equal(forwardReasonLabel(null), null);
  });

  it('no longer says an unplaceable message gets no reply', () => {
    assert.match(othersReasonLabel('unclear')!, /asked what they need/);
  });
});

describe('an email held back by its settings', () => {
  it('says what did not happen, why, and who would have had it', () => {
    assert.equal(heldLine(null), null);
    assert.equal(heldLine({ reason: 'email_read_only', reply: 'x', forward_to: 'Sari' }), 'Not forwarded or answered: the email channel only reads. Would have gone to Sari.');
    assert.equal(heldLine({ reason: 'reply_off', reply: 'x', forward_to: null }), 'Not answered: email replies are not switched on for this category.');
  });
  it('names every file of a mail that has several', () => {
    const content = { type: 'document', text: 'Hi', mime_type: 'application/pdf', has_media: true, files: ['a.pdf', 'b.jpg'] };
    assert.equal(describeContent(content, 'document').attachment, '2 files · a.pdf, b.jpg');
  });
});

it('labels the first message and each change of category, not every message', () => {
  const said = (id: string, category: string | null) => ({ id, categorization: category ? { category } : null }) as unknown as ThreadMessage;
  assert.deepEqual([...categoryChanges([said('1', 'OTHERS'), said('2', null), said('3', 'SALES'), said('4', 'SALES'), said('5', 'OTHERS')])], ['1', '3', '5']);
});
