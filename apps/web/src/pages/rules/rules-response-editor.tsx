import { MessageSquareReply, MessageSquareText, ShieldAlert } from 'lucide-react';
import { Alert, Card, Field, Input, Segmented, Select, StatusPill, Textarea, Toggle } from '../../components';
import { LANGUAGES, LANGUAGE_LABEL, type Category, type Language } from '../rules-policy.types';
import { PhraseList, Placeholder, Problem, ReplyBubble, SubHeading, matcher } from './rules-shared';
import { reportsGoToAudit } from './rules-state';
import type { RulesPolicy } from './use-rules-policy';

/** Made-up PIC details for the preview only. The real line is filled in by the system after the AI writes. */
const SAMPLE_PIC = { name: 'Budi Santoso', number: '+62 812-3456-7890' };

const languageOptions = LANGUAGES.map((code) => ({ id: code, label: LANGUAGE_LABEL[code] }));

/**
 * One category's approved reply, one language at a time, with a preview of what the customer
 * receives — including the contact line the system appends afterwards.
 *
 * SALES always replies, because the intake asks its questions that way, so its header carries a
 * pill rather than a switch. Others has a real switch (`fallback.others_auto_ack`), the same one that
 * also sits in Advanced.
 */
export function AutoReplyCard({ state, category, language, onLanguage }: {
  state: RulesPolicy; category: Category; language: Language; onLanguage(next: Language): void;
}) {
  const { policy, update, capabilities, draft, issues } = state;
  const problem = matcher(issues, 'response_policy');
  const fallbackProblem = matcher(issues, 'fallback');
  const readOnly = !capabilities.edit || !draft;
  if (!policy) return null;

  const response = policy.response_policy;
  const entry = response.categories[category]!;
  const isOthers = category === 'OTHERS';
  const isSales = category === 'SALES';
  // A checklist asks its questions through this reply, so it stays on with it, like the Sales intake.
  const asks = policy.sales_intake?.checklists[category]?.enabled === true;
  const behaviour = policy.routing.behaviour[category]!;
  const setBehaviour = (part: Partial<typeof behaviour>) =>
    update((next) => { next.routing.behaviour[category] = { ...next.routing.behaviour[category]!, ...part }; });
  const routingProblem = matcher(issues, 'routing');
  const contactLine = (response.pic_contact_line[language] ?? response.pic_contact_line.id)
    .replaceAll('{name}', SAMPLE_PIC.name).replaceAll('{number}', SAMPLE_PIC.number);
  const preview = [entry.messages[language], behaviour.include_pic_contact ? contactLine : null].filter(Boolean).join('\n\n');

  return <Card title="Auto-reply" subtitle="One message, sent before forwarding" icon={MessageSquareReply}
    actions={isOthers
      ? <Toggle checked={policy.fallback.others_auto_ack} disabled={readOnly} ariaLabel="Send a short reply to Others messages"
        onChange={(next) => update((draftPolicy) => { draftPolicy.fallback.others_auto_ack = next; })} />
      : asks
        ? <StatusPill tone="emerald" title="This category's questions are sent through this reply. Switch them off to switch the reply off.">Always on</StatusPill>
      : isSales
        ? <StatusPill tone="emerald" title="The Sales intake asks its questions through this reply, so it cannot be switched off.">Always on</StatusPill>
        : <Toggle checked={behaviour.auto_reply} disabled={readOnly} ariaLabel={`Send an auto-reply to ${category} messages`}
          onChange={(next) => setBehaviour({ auto_reply: next, ...(next ? {} : { include_pic_contact: false }) })} />}>
    <div className="space-y-4">
      {isOthers && <Problem messages={fallbackProblem('others_auto_ack')} />}
      {!isOthers && !behaviour.auto_reply && <p className="m-0 text-small leading-[1.5] text-muted">
        Off: the customer hears nothing from the assistant for these messages.
        {category === 'HR' ? ' A misconduct report is still answered.' : ' The text below is kept for when it is switched on.'}
      </p>}
      {asks && <p className="m-0 text-small leading-[1.5] text-muted">
        Customers first get the questions below. This text is used for a message that skips them, such as a complaint.
      </p>}
      {isSales && <p className="m-0 text-small leading-[1.5] text-muted">
        While the Sales intake is on, customers first get the texts under Sales intake. This one is used when the intake
        is off, and for a Sales message that skips it, such as a complaint.
      </p>}
      {!isOthers && <div className="flex flex-col gap-3">
        <Field label="How the reply is written" htmlFor={`rules-reply-mode-${category}`}
          hint={behaviour.reply_mode === 'exact'
            ? 'The text below is sent as written, in the language of the customer.'
            : 'The AI words each reply from the text below, in the language of the customer.'}>
          <Select id={`rules-reply-mode-${category}`} value={behaviour.reply_mode} disabled={readOnly || !behaviour.auto_reply}
            options={[{ value: 'ai', label: 'Worded by the AI' }, { value: 'exact', label: 'Sent as written' }]}
            onChange={(event) => setBehaviour({ reply_mode: event.target.value as 'ai' | 'exact' })} />
        </Field>
        <Toggle checked={behaviour.include_pic_contact} label="Include the PIC contact"
          disabled={readOnly || !behaviour.auto_reply || !behaviour.forward}
          hint={behaviour.forward ? 'Adds the name and number of the PIC who received the message.' : 'Available when these messages are forwarded.'}
          onChange={(next) => setBehaviour({ include_pic_contact: next })} />
        <Problem messages={routingProblem(`rules.${Object.keys(policy.routing.behaviour).indexOf(category)}.`)} />
      </div>}
      <Segmented size="sm" label="Reply language" value={language} onChange={onLanguage} options={languageOptions} />

      {category === 'SALES' && <p className="m-0 text-small text-muted">
        While the Sales checklist runs, its questions come from the Sales intake section. This text and tone are used when a sales message is
        answered outside the checklist, and as style guidance when the AI words the checklist replies.
      </p>}
      <Field label={`Reply text · ${LANGUAGE_LABEL[language]}`}
        hint={`${entry.messages[language].length} characters · limit ${response.limits.max_characters}`}>
        <Textarea rows={6} value={entry.messages[language]} disabled={readOnly}
          data-testid={`rules-response-text-${category}-${language}`}
          onChange={(event) => update((next) => { next.response_policy.categories[category]!.messages[language] = event.target.value; })} />
        <Problem messages={problem(`categories.${category}.messages.${language}`)} />
      </Field>

      <Field label="Tone" hint="Style guidance for the AI. It is not sent to the sender.">
        <Input value={entry.tone} disabled={readOnly}
          onChange={(event) => update((next) => { next.response_policy.categories[category]!.tone = event.target.value; })} />
        <Problem messages={problem(`categories.${category}.tone`)} />
      </Field>

      <div className="space-y-2">
        <SubHeading>Preview</SubHeading>
        {preview.trim() ? <ReplyBubble>{preview}</ReplyBubble> : <div className="text-small text-muted">No text for this language yet.</div>}
        <p className="m-0 text-small leading-[1.5] text-muted">
          {isOthers
            ? 'Others messages never include the PIC contact.'
            : !behaviour.include_pic_contact ? 'No PIC contact is included.'
            : 'The PIC contact line is added after the AI writes, from the PIC registry. The AI never sees or writes phone numbers. The preview uses made-up PIC details.'}
        </p>
      </div>
    </div>
  </Card>;
}

const OTHERS_MESSAGES = [
  ['out_of_scope', 'Request outside the product line', 'Name what Integra makes, so the buyer knows where to come back to.'],
  ['media_no_caption', 'File without a caption', 'Ask the sender to describe what they need in a few words. Do not guess what the file contains.'],
  ['unclear', 'Message that cannot be placed', 'One question per paragraph; leave a blank line between them. The AI writes its own question about what the customer said and falls back to these, a different one each time. Name no team.'],
  ['unclear_handover', 'Unplaceable message handed to the General PIC', 'Sent instead of a third question, when the conversation goes to the General PIC. One variant per paragraph. Name no team or person and promise no time.'],
  ['salutation', 'Greeting with nothing else', 'Return the greeting and offer help. Only for greetings; thank-you messages get no reply.'],
] as const;

/** Replies that hold several variants, one per paragraph. */
const VARIANT_MESSAGES: ReadonlySet<string> = new Set(['unclear', 'unclear_handover']);

/** The fixed replies an Others message can receive. Which reasons earn one is locked. */
export function OthersRepliesCard({ state, language, onLanguage }: {
  state: RulesPolicy; language: Language; onLanguage(next: Language): void;
}) {
  const { policy, update, capabilities, draft, issues } = state;
  const problem = matcher(issues, 'response_policy');
  const readOnly = !capabilities.edit || !draft;
  if (!policy) return null;
  const response = policy.response_policy;

  return <Card title="Replies for Others messages" subtitle="Sent as written, never with a PIC contact" icon={MessageSquareText}
    actions={<Segmented size="sm" label="Language of the Others replies" value={language} onChange={onLanguage} options={languageOptions} />}>
    <div className="space-y-4">
      <p className="m-0 text-small leading-[1.5] text-muted">
        Others messages get a reply in only these cases. The AI does not reword these texts, except the question to an
        unplaceable message, which it writes itself and falls back to these when its own does not pass the checks. The
        refusal is sent only when the AI is sure the goods are outside Integra&apos;s line; when in doubt, the message is
        forwarded without a reply. Spam and automated messages are never answered, because replying to spam tells the
        sender this number is active. An unplaceable message is asked about twice; the next one goes to the General PIC
        with the handover line. The replies to unplaceable messages and to bare greetings each have their own switch in
        Advanced.
      </p>
      <div className="grid gap-4 xl:grid-cols-2">
        {OTHERS_MESSAGES.map(([reason, title, hint]) => <Field key={reason} label={`${title} · ${LANGUAGE_LABEL[language]}`} hint={hint}>
          <Textarea rows={VARIANT_MESSAGES.has(reason) ? 8 : 3} value={response.others_messages[reason][language]} disabled={readOnly}
            data-testid={`rules-others-message-${reason}-${language}`}
            onChange={(event) => update((next) => { next.response_policy.others_messages[reason][language] = event.target.value; })} />
          <Problem messages={problem(`others_messages.${reason}.${language}`)} />
        </Field>)}
      </div>
    </div>
  </Card>;
}

/**
 * The approved reply to a report of misconduct by an employee, in the user's own wording (2026-12-11):
 * the AI follows it closely and may add one short line of concern. Shown with the category every
 * report is filed under: Internal audit once that is active, HR until then. The AI writes its own reply for each sender; this text goes out when that reply does not
 * pass the checks. The rules the reply follows are fixed by the system and are not edited here.
 */
export function MisconductReplyCard({ state, language, onLanguage }: {
  state: RulesPolicy; language: Language; onLanguage(next: Language): void;
}) {
  const { policy, update, capabilities, draft, issues } = state;
  const problem = matcher(issues, 'response_policy');
  const readOnly = !capabilities.edit || !draft;
  if (!policy) return null;
  const text = policy.response_policy.misconduct_report[language];
  const audit = reportsGoToAudit(policy.categories.definitions);
  const confidential = policy.routing.behaviour.INTERNAL_AUDIT?.confidential === true;

  return <Card title="Reply to a misconduct report" subtitle="Fallback text, never with a PIC contact" icon={ShieldAlert}
    actions={<Segmented size="sm" label="Language of the misconduct report reply" value={language} onChange={onLanguage} options={languageOptions} />}>
    <div className="space-y-4">
      <p className="m-0 text-small leading-[1.5] text-muted">
        {audit
          ? 'A report of misconduct by an employee is always filed as Internal audit and forwarded only to its PIC. While nobody is on that team, the report goes to no other team and an alert is raised. Archiving this category sends reports back to HR.'
          : 'A report of misconduct by an employee is filed as HR and forwarded to the misconduct team (HR_MISCONDUCT), or to the HR team while nobody is on it. It goes to Internal audit instead once a category with the code INTERNAL_AUDIT is published.'}
        {' '}The AI follows this text closely in the sender's language and may add
        one short line of concern, never overdone. It never asks the sender for more information or asks a question,
        never names the person reported, never judges the report, and promises no sanction, no outcome and no time.
        When its reply does not pass those checks, this text is sent as written.
      </p>
      {audit && !confidential && <Alert tone="warning" title="Internal audit is not confidential">
        Accounts without a department can read these reports. Switch on the confidential setting of this category to limit them to Internal audit.
      </Alert>}
      <Field label={`Reply text · ${LANGUAGE_LABEL[language]}`}
        hint={`${text.length} characters · limit ${policy.response_policy.limits.max_characters}. No phone number, email or contact, and no request for more information.`}>
        <Textarea rows={4} value={text} disabled={readOnly} data-testid={`rules-misconduct-report-${language}`}
          onChange={(event) => update((next) => { next.response_policy.misconduct_report[language] = event.target.value; })} />
        <Problem messages={problem(`misconduct_report.${language}`)} />
      </Field>
    </div>
  </Card>;
}

const CONTENT_RULES = [
  ['must_not_promise', 'Must not be promised', 'price', 'Things only staff may confirm.'],
  ['must_not_contain', 'Must not appear in the text', 'invented product specifications', 'Content that must not appear, even when it is not a promise.'],
  ['must_convey', 'Must come across', 'the message has been received', 'What every reply has to say.'],
] as const;

/** Limits, emoji, complaint tone, content rules and the PIC contact line: one set for every category. */
export function GeneralReplySettings({ state }: { state: RulesPolicy }) {
  const { policy, update, capabilities, draft, issues } = state;
  const problem = matcher(issues, 'response_policy');
  const readOnly = !capabilities.edit || !draft;
  if (!policy) return null;
  const response = policy.response_policy;

  return <div className="space-y-5">
    <div className="grid gap-4 sm:grid-cols-3">
      <Field label="Maximum sentences" hint="1 to 10 sentences.">
        <Input type="number" min={1} max={10} value={response.limits.max_sentences} disabled={readOnly}
          onChange={(event) => update((next) => { next.response_policy.limits.max_sentences = Number(event.target.value); })} />
      </Field>
      <Field label="Maximum characters" hint="80 to 2,000 characters.">
        <Input type="number" min={80} max={2000} value={response.limits.max_characters} disabled={readOnly}
          onChange={(event) => update((next) => { next.response_policy.limits.max_characters = Number(event.target.value); })} />
      </Field>
      <div className="flex items-end pb-1">
        <Toggle checked={response.limits.emoji} disabled={readOnly} label="Allow emoji"
          hint="Off by default so replies stay formal."
          onChange={(next) => update((draftPolicy) => { draftPolicy.response_policy.limits.emoji = next; })} />
      </div>
    </div>

    <Field label="Tone for complaints"
      hint="Added when the sender complains about goods, delivery or an invoice. Show empathy without admitting fault.">
      <Textarea rows={3} value={response.complaint_tone} disabled={readOnly}
        data-testid="rules-response-complaint-tone"
        onChange={(event) => update((next) => { next.response_policy.complaint_tone = event.target.value; })} />
      <Problem messages={problem('complaint_tone')} />
    </Field>

    <div className="space-y-4 rounded-md border border-hairline p-4">
      <SubHeading hint={<>These three lists are read to the AI as written whenever it writes a reply. Adding lines is
        safe. The four core promises (price, stock availability, delivery schedule and order confirmation) cannot be
        removed: the draft is rejected if one is missing. On top of these lists, seven permanent bans live in the code
        (among them offering a refund or discount, admitting fault and naming a date), and they always apply.</>}>
        Content rules
      </SubHeading>
      {CONTENT_RULES.map(([key, title, placeholder, hint]) => <Field key={key} label={title} hint={hint}>
        <PhraseList items={response[key]} readOnly={readOnly} label={title} placeholder={placeholder}
          onChange={(items) => update((next) => { next.response_policy[key] = items; })} />
        <Problem messages={problem(key)} />
      </Field>)}
    </div>

    <div className="space-y-4 rounded-md border border-hairline p-4">
      <SubHeading hint={<><Placeholder>{'{name}'}</Placeholder> and <Placeholder>{'{number}'}</Placeholder> are filled in by
        the system from the PIC registry in Settings. Both are required and cannot be removed: the AI is never asked to
        write a phone number itself.</>}>
        PIC contact line format
      </SubHeading>
      <div className="grid gap-4 lg:grid-cols-3">
        {LANGUAGES.map((code) => <Field key={code} label={LANGUAGE_LABEL[code]}>
          <Input value={response.pic_contact_line[code]} disabled={readOnly}
            onChange={(event) => update((next) => { next.response_policy.pic_contact_line[code] = event.target.value; })} />
          <Problem messages={problem('pic_contact_line', code)} />
        </Field>)}
      </div>
    </div>
  </div>;
}
