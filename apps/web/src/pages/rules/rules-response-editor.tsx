import { BadgeCheck, MessageSquareReply, MessageSquareText, ShieldAlert } from 'lucide-react';
import { Alert, Card, Field, Input, Segmented, Select, StatusPill, Textarea, Toggle } from '../../components';
import { LANGUAGES, LANGUAGE_LABEL, type Category, type Language } from '../rules-policy.types';
import { PhraseList, Placeholder, Problem, ReplyBubble, SubHeading, matcher } from './rules-shared';
import { reportsGoToAudit } from './rules-state';
import type { CategoryState, RulesPolicy } from './use-rules-policy';
import { t } from '../../i18n/t.ts';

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
  state: CategoryState; category: Category; language: Language; onLanguage(next: Language): void;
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

  const status = !isOthers && (asks || isSales)
    ? asks ? t('Used when the questions are skipped, such as for a complaint') : t('Used when the Sales questions are skipped, such as for a complaint')
    : isOthers ? undefined : t('Sent once, before forwarding');

  return <Card title={t('Auto-reply')} subtitle={status} icon={MessageSquareReply}
    actions={isOthers
      ? <Toggle checked={policy.fallback.others_auto_ack} disabled={readOnly} ariaLabel={t('Send a short reply to Others messages')}
        onChange={(next) => update((draftPolicy) => { draftPolicy.fallback.others_auto_ack = next; })} />
      : asks || isSales
        ? <StatusPill tone="emerald" title={t('The questions are sent through this reply')}>{t('Always on')}</StatusPill>
        : <Toggle checked={behaviour.auto_reply} disabled={readOnly} ariaLabel={t('Send an auto-reply to {0} messages', category)}
          onChange={(next) => setBehaviour({ auto_reply: next, ...(next ? {} : { include_pic_contact: false }) })} />}>
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-5">
        {isOthers && <Problem messages={fallbackProblem('others_auto_ack')} />}
        <Segmented size="sm" label={t('Reply language')} value={language} onChange={onLanguage} options={languageOptions} className="self-start" />
        <Field label={t('Reply text')} hint={<span className="tabular-nums">{entry.messages[language].length} / {response.limits.max_characters}</span>}>
          <Textarea rows={6} value={entry.messages[language]} disabled={readOnly}
            data-testid={`rules-response-text-${category}-${language}`}
            onChange={(event) => update((next) => { next.response_policy.categories[category]!.messages[language] = event.target.value; })} />
          <Problem messages={problem(`categories.${category}.messages.${language}`)} />
        </Field>
        <Field label={t('Tone, for the AI')}>
          <Input value={entry.tone} disabled={readOnly}
            onChange={(event) => update((next) => { next.response_policy.categories[category]!.tone = event.target.value; })} />
          <Problem messages={problem(`categories.${category}.tone`)} />
        </Field>
        {!isOthers && <>
          <Select label={t('Wording')} wrapperClassName="max-w-sm" value={behaviour.reply_mode} disabled={readOnly || !behaviour.auto_reply}
            options={[{ value: 'ai', label: t('The AI rewords the text') }, { value: 'exact', label: t('Sent exactly as written') }]}
            onChange={(event) => setBehaviour({ reply_mode: event.target.value as 'ai' | 'exact' })} />
          <Toggle checked={behaviour.include_pic_contact} label={t('Add the PIC\'s name and number')}
            disabled={readOnly || !behaviour.auto_reply || !behaviour.forward}
            onChange={(next) => setBehaviour({ include_pic_contact: next })} />
          <Problem messages={routingProblem(`rules.${Object.keys(policy.routing.behaviour).indexOf(category)}.`)} />
        </>}
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <SubHeading>{t('Preview')}</SubHeading>
        {!isOthers && !behaviour.auto_reply
          ? <div className="text-small text-muted">{t('Off: customers get no reply.')}</div>
          : preview.trim() ? <ReplyBubble>{preview}</ReplyBubble> : <div className="text-small text-muted">{t('No text in this language.')}</div>}
      </div>
    </div>
  </Card>;
}

const OTHERS_MESSAGES = [
  ['out_of_scope', t('Request outside the product line'), ''],
  ['media_no_caption', t('File without a caption'), ''],
  ['unclear', t('Message that cannot be placed'), t('One question per paragraph, with a blank line between')],
  ['unclear_handover', t('Handed to the General PIC'), t('One version per paragraph, with a blank line between')],
  ['salutation', t('Greeting with nothing else'), ''],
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

  return <Card title={t('Replies for Others messages')} icon={MessageSquareText}
    actions={<Segmented size="sm" label={t('Language of the Others replies')} value={language} onChange={onLanguage} options={languageOptions} />}>
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-2">
        {OTHERS_MESSAGES.map(([reason, title, hint]) => <Field key={reason} label={title} hint={hint || undefined}>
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
  state: CategoryState; language: Language; onLanguage(next: Language): void;
}) {
  const { policy, update, capabilities, draft, issues } = state;
  const problem = matcher(issues, 'response_policy');
  const readOnly = !capabilities.edit || !draft;
  if (!policy) return null;
  const text = policy.response_policy.misconduct_report[language];
  const audit = reportsGoToAudit(policy.categories.definitions);
  const confidential = policy.routing.behaviour.INTERNAL_AUDIT?.confidential === true;

  return <Card title={t('Reply to a misconduct report')} subtitle={audit ? t('Used for every report. HR has work, safety and conduct reports, Internal audit has fraud and leaked data') : t('Reports go to the HR misconduct team')} icon={ShieldAlert}
    actions={<Segmented size="sm" label={t('Language of the misconduct report reply')} value={language} onChange={onLanguage} options={languageOptions} />}>
    <div className="space-y-4">
      {audit && !confidential && <Alert tone="warning" title={t('Internal audit is not confidential: other accounts can read these reports')} />}
      <Field label={t('Reply text')}
        hint={t('{0} / {1} · No contact details and no questions', text.length, policy.response_policy.limits.max_characters)}>
        <Textarea rows={4} value={text} disabled={readOnly} data-testid={`rules-misconduct-report-${language}`}
          onChange={(event) => update((next) => { next.response_policy.misconduct_report[language] = event.target.value; })} />
        <Problem messages={problem(`misconduct_report.${language}`)} />
      </Field>
    </div>
  </Card>;
}

const CONTENT_RULES = [
  ['must_not_promise', t('Must not be promised'), 'price', t('One per line')],
  ['must_not_contain', t('Must not appear in the text'), t('invented product specifications'), t('One per line')],
  ['must_convey', t('Must come across'), t('the message has been received'), t('One per line')],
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
      <Field label={t('Maximum sentences')} hint={t('1 to 10')}>
        <Input type="number" min={1} max={10} value={response.limits.max_sentences} disabled={readOnly}
          onChange={(event) => update((next) => { next.response_policy.limits.max_sentences = Number(event.target.value); })} />
      </Field>
      <Field label={t('Maximum characters')} hint={t('80 to 2,000')}>
        <Input type="number" min={80} max={2000} value={response.limits.max_characters} disabled={readOnly}
          onChange={(event) => update((next) => { next.response_policy.limits.max_characters = Number(event.target.value); })} />
      </Field>
      <div className="flex items-end pb-1">
        <Toggle checked={response.limits.emoji} disabled={readOnly} label={t('Allow emoji')}
          onChange={(next) => update((draftPolicy) => { draftPolicy.response_policy.limits.emoji = next; })} />
      </div>
    </div>

    <Field label={t('Tone for complaints')}
>
      <Textarea rows={3} value={response.complaint_tone} disabled={readOnly}
        data-testid="rules-response-complaint-tone"
        onChange={(event) => update((next) => { next.response_policy.complaint_tone = event.target.value; })} />
      <Problem messages={problem('complaint_tone')} />
    </Field>

    <div className="space-y-4 rounded-md border border-hairline p-4">
      <SubHeading>{t('Content rules')}</SubHeading>
      {CONTENT_RULES.map(([key, title, placeholder, hint]) => <Field key={key} label={title} hint={hint}>
        <PhraseList items={response[key]} readOnly={readOnly} label={title} placeholder={placeholder}
          onChange={(items) => update((next) => { next.response_policy[key] = items; })} />
        <Problem messages={problem(key)} />
      </Field>)}
    </div>

    <div className="space-y-4 rounded-md border border-hairline p-4">
      <SubHeading hint={<>{t('Keep')}{' '}<Placeholder>{'{name}'}</Placeholder>{' '}{t('and')}{' '}<Placeholder>{'{number}'}</Placeholder>.</>}>{t('PIC contact line')}</SubHeading>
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

/** What the AI may state for one category when a customer asks (`response_policy.categories.*.facts`). */
export function ApprovedFactsCard({ state, category }: { state: CategoryState; category: Category }) {
  const { policy, update, capabilities, draft, issues } = state;
  const facts = policy?.response_policy.categories[category]?.facts;
  if (!facts) return null;
  const problem = matcher(issues, 'response_policy');
  return <Card title={t('Approved facts')} subtitle={t('The AI may state these when a customer asks. No prices, stock or delivery times.')} icon={BadgeCheck}>
    <Field label={t('One fact per line')} hint={<span className="tabular-nums">{facts.filter((line) => line.trim()).length} / 30</span>}>
      <Textarea rows={6} value={facts.join('\n')} disabled={!capabilities.edit || !draft} data-testid={`rules-facts-${category}`}
        placeholder={t('For example: The showroom is open Monday to Friday, 08:00 to 16:00.')}
        onChange={(event) => update((next) => { next.response_policy.categories[category]!.facts = event.target.value ? event.target.value.split('\n') : []; })}/>
      <Problem messages={problem(`categories.${category}.facts`)}/>
    </Field>
  </Card>;
}
