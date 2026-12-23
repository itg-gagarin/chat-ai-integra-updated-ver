import { useState } from 'react';
import { ClipboardList, ListChecks, MessageSquareText } from 'lucide-react';
import { Alert, Card, Collapsible, Field, Input, Segmented, Textarea, Toggle } from '../../components';
import { LANGUAGES, LANGUAGE_LABEL, type Language } from '../rules-policy.types';
import { Problem, matcher } from './rules-shared';
import type { CategoryState } from './use-rules-policy';
import { t } from '../../i18n/t.ts';

/** The four approved lines, in the order the buyer would meet them. */
const MESSAGES: Array<[string, string, string]> = [
  ['opening', t('Before the first question'), ''],
  ['follow_up', t('Before each next question'), ''],
  ['handover', t('When all questions are answered'), t('The PIC contact is added after it')],
  ['handover_early', t('When it ends early'), t('The buyer asked for a person or stopped replying')],
];

/**
 * What the assistant collects from a Sales enquiry before a salesperson takes over.
 *
 * Only wording and pacing are here. Which fields exist, and that leaving the intake always
 * forwards, are fixed by the system — so this pane cannot produce a checklist nobody answers or
 * an enquiry nobody receives.
 */
export function RulesIntakeEditor({ policy: state, department = false }: {
  policy: CategoryState;
  /** On the Sales department's own page: the limits and the choice of checklist are a super admin's. */
  department?: boolean;
}) {
  const { policy, update, capabilities, draft, issues } = state;
  const [language, setLanguage] = useState<Language>('id');
  const problem = matcher(issues, 'sales_intake');
  const readOnly = !capabilities.edit || !draft;

  if (!policy) return null;
  const intake = policy.sales_intake;

  if (!intake) {
    return <Alert tone="info" title={t('This version has no Sales questions of its own')}>{t('Create a draft with')}{' '}<strong className="font-medium text-ink">{t('Start from rule files')}</strong>{' '}{t('to edit them here.')}</Alert>;
  }

  const shortFields = intake.fields.filter((field) => field.scope !== 'full');
  const fullOnly = intake.fields.filter((field) => field.scope === 'full');
  const languageSwitch = (label: string) => <Segmented size="sm" label={label} value={language} onChange={setLanguage}
    options={LANGUAGES.map((code) => ({ id: code, label: LANGUAGE_LABEL[code] }))} />;

  return <div className="flex flex-col gap-6">
    <Card title={t('Questions for buyers')} icon={ClipboardList} subtitle={t('Asked one at a time before the lead goes to a PIC')}>
      <div className="flex flex-col gap-5">
        <Toggle checked={intake.enabled} disabled={readOnly}
          label={t('Ask these questions first')}
          onChange={(next) => update((draftPolicy) => { draftPolicy.sales_intake!.enabled = next; })} />

        {!department && <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={t('Most question turns')} hint={t('1 to 6')}>
            <Input type="number" min={1} max={6} value={intake.limits.max_ask_turns} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => { draftPolicy.sales_intake!.limits.max_ask_turns = Number(event.target.value); })} />
            <Problem messages={problem('limits.max_ask_turns')} />
          </Field>
          <Field label={t('Questions per message')} hint={t('1 to 4')}>
            <Input type="number" min={1} max={4} value={intake.limits.max_questions_per_message} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => {
                const value = Number(event.target.value);
                draftPolicy.sales_intake!.limits.max_questions_per_message = value;
                draftPolicy.sales_intake!.limits.min_questions_per_message = Math.min(draftPolicy.sales_intake!.limits.min_questions_per_message, value);
              })} />
            <Problem messages={problem('limits.max_questions_per_message')} />
          </Field>
          <Field label={t('Hours of silence')} hint={t('Then forwarded')}>
            <Input type="number" min={0.25} max={48} step={0.25} value={intake.limits.idle_handover_hours} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => { draftPolicy.sales_intake!.limits.idle_handover_hours = Number(event.target.value); })} />
            <Problem messages={problem('limits.idle_handover_hours')} />
          </Field>
          <Field label={t('Longest, in hours')} hint={t('Then forwarded')}>
            <Input type="number" min={1} max={72} value={intake.limits.max_intake_hours} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => { draftPolicy.sales_intake!.limits.max_intake_hours = Number(event.target.value); })} />
            <Problem messages={problem('limits.max_intake_hours')} />
          </Field>
        </div>}
      </div>
    </Card>

    <div className="grid gap-6 xl:grid-cols-2">
      <Card title={t('Questions')} icon={ListChecks} actions={languageSwitch(t('Language of the checklist questions'))}
        >
        <div className="flex flex-col gap-4">
          {[...shortFields, ...fullOnly].map((field) => {
            // Validation paths address fields by their position in the document, not by key, and the
            // list above is reordered for reading — so the index has to be looked up or an error
            // would be reported against the wrong question, or against none at all.
            const position = intake.fields.findIndex((candidate) => candidate.key === field.key);
            return <Field key={field.key}
              label={`${field.label}${field.scope === 'full' ? t(' · export and bulk only') : ''}`}>
              <Textarea rows={2} value={field.questions[language]} disabled={readOnly}
                data-testid={`rules-intake-question-${field.key}`}
                onChange={(event) => update((draftPolicy) => {
                  const target = draftPolicy.sales_intake!.fields.find((candidate) => candidate.key === field.key);
                  if (target) target.questions[language] = event.target.value;
                })} />
              <Problem messages={problem(`fields.${position}.questions.${language}`)} />
            </Field>;
          })}
        </div>
      </Card>

      <Card title={t('Lines around the questions')} icon={MessageSquareText} actions={languageSwitch(t('Language of the opening and closing lines'))}>
        <div className="flex flex-col gap-4">
          {MESSAGES.map(([key, label, hint]) => <Field key={key} label={label} hint={hint || undefined}>
            <Textarea rows={2} value={intake.messages[key]?.[language] ?? ''} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => {
                const messages = draftPolicy.sales_intake!.messages[key];
                if (messages) messages[language] = event.target.value;
              })} />
            <Problem messages={problem(`messages.${key}.${language}`)} />
          </Field>)}
        </div>
      </Card>
    </div>

    {!department && <Collapsible id="rules-intake-scope"
      title={t('When the export questions are asked')}>
      <Field label={t('Rule for the AI')}>
        <Textarea rows={4} value={intake.scope_policy} disabled={readOnly}
          onChange={(event) => update((draftPolicy) => { draftPolicy.sales_intake!.scope_policy = event.target.value; })} />
        <Problem messages={problem('scope_policy')} />
      </Field>
    </Collapsible>}
  </div>;
}
