import { useState } from 'react';
import { ClipboardList, ListChecks, MessageSquareText } from 'lucide-react';
import { Alert, Card, Collapsible, Field, Input, Segmented, Textarea, Toggle } from '../../components';
import { LANGUAGES, LANGUAGE_LABEL, type Language } from '../rules-policy.types';
import { PaneCaption, Problem, matcher } from './rules-shared';
import type { RulesPolicy } from './use-rules-policy';

/** The four approved lines, in the order the buyer would meet them. */
const MESSAGES: Array<[string, string, string]> = [
  ['opening', 'Opening line', 'Comes before the first question and runs straight into it, so write it the way people talk.'],
  ['follow_up', 'Linking line', 'Used for the second question onwards. The shorter, the more natural.'],
  ['handover', 'When the details are complete', 'Sent when the whole checklist is filled in. The system adds the PIC contact after it.'],
  ['handover_early', 'When handed over early', 'Used when the buyer asks for a person, stops replying, or the question limit is reached. It deliberately gives no reason.'],
];

/**
 * What the assistant collects from a Sales enquiry before a salesperson takes over.
 *
 * Only wording and pacing are here. Which fields exist, and that leaving the intake always
 * forwards, are fixed by the system — so this pane cannot produce a checklist nobody answers or
 * an enquiry nobody receives.
 */
export function RulesIntakeEditor({ policy: state }: { policy: RulesPolicy }) {
  const { policy, update, capabilities, draft, issues } = state;
  const [language, setLanguage] = useState<Language>('id');
  const problem = matcher(issues, 'sales_intake');
  const readOnly = !capabilities.edit || !draft;

  if (!policy) return null;
  const intake = policy.sales_intake;

  if (!intake) {
    return <div className="flex flex-col gap-4">
      <PaneCaption>What a prospective buyer is asked before the lead goes to a PIC.</PaneCaption>
      <Alert tone="info" title="This version was made before the intake settings existed">
        This draft runs on the built-in rule files. Create a new draft with{' '}
        <strong className="font-medium text-ink">Start from rule files</strong> to manage it from this page.
      </Alert>
    </div>;
  }

  const shortFields = intake.fields.filter((field) => field.scope !== 'full');
  const fullOnly = intake.fields.filter((field) => field.scope === 'full');
  const languageSwitch = (label: string) => <Segmented size="sm" label={label} value={language} onChange={setLanguage}
    options={LANGUAGES.map((code) => ({ id: code, label: LANGUAGE_LABEL[code] }))} />;

  return <div className="flex flex-col gap-4">
    <PaneCaption>
      What a prospective buyer is asked before the lead goes to a PIC. The questions are sent as written, one at a
      time; the AI only reads the answers.
    </PaneCaption>

    <Card title="Collecting requirements" icon={ClipboardList} subtitle="Pacing and limits for the Sales checklist">
      <div className="flex flex-col gap-4">
        <Toggle checked={intake.enabled} disabled={readOnly}
          label="Collect requirements before forwarding a Sales message"
          hint="When off, a Sales message gets one reply and is forwarded straight away, as before."
          onChange={(next) => update((draftPolicy) => { draftPolicy.sales_intake!.enabled = next; })} />

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Maximum question turns" hint="1 to 6. An upper limit: the AI stops asking once the checklist is complete. Export has 6 questions, local 5.">
            <Input type="number" min={1} max={6} value={intake.limits.max_ask_turns} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => { draftPolicy.sales_intake!.limits.max_ask_turns = Number(event.target.value); })} />
            <Problem messages={problem('limits.max_ask_turns')} />
          </Field>
          <Field label="Questions per message" hint="1 means one question per reply.">
            <Input type="number" min={1} max={4} value={intake.limits.max_questions_per_message} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => {
                const value = Number(event.target.value);
                draftPolicy.sales_intake!.limits.max_questions_per_message = value;
                draftPolicy.sales_intake!.limits.min_questions_per_message = Math.min(draftPolicy.sales_intake!.limits.min_questions_per_message, value);
              })} />
            <Problem messages={problem('limits.max_questions_per_message')} />
          </Field>
          <Field label="Hand over after silence (hours)" hint="When the buyer stops replying this long, the lead is forwarded anyway.">
            <Input type="number" min={0.25} max={48} step={0.25} value={intake.limits.idle_handover_hours} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => { draftPolicy.sales_intake!.limits.idle_handover_hours = Number(event.target.value); })} />
            <Problem messages={problem('limits.idle_handover_hours')} />
          </Field>
          <Field label="Maximum intake age (hours)" hint="However active the conversation, the lead is handed over after this.">
            <Input type="number" min={1} max={72} value={intake.limits.max_intake_hours} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => { draftPolicy.sales_intake!.limits.max_intake_hours = Number(event.target.value); })} />
            <Problem messages={problem('limits.max_intake_hours')} />
          </Field>
        </div>
      </div>
    </Card>

    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Checklist questions" icon={ListChecks} actions={languageSwitch('Language of the checklist questions')}
        subtitle="The questions are locked; only their wording can change. The first three are for ordinary orders, the rest only for export or bulk requests.">
        <div className="flex flex-col gap-4">
          {[...shortFields, ...fullOnly].map((field) => {
            // Validation paths address fields by their position in the document, not by key, and the
            // list above is reordered for reading — so the index has to be looked up or an error
            // would be reported against the wrong question, or against none at all.
            const position = intake.fields.findIndex((candidate) => candidate.key === field.key);
            return <Field key={field.key}
              label={`${field.label}${field.scope === 'full' ? ' · export or bulk only' : ''}`}>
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

      <Card title="Opening and closing lines" icon={MessageSquareText} actions={languageSwitch('Language of the opening and closing lines')}
        subtitle={`Wording in ${LANGUAGE_LABEL[language]}`}>
        <div className="flex flex-col gap-4">
          {MESSAGES.map(([key, label, hint]) => <Field key={key} label={label} hint={hint}>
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

    <Collapsible id="rules-intake-scope"
      title="When the long checklist is used"
      summary="Guidance for the AI when choosing between the short checklist and the export checklist. Change it only when export orders are often asked too little, or the other way round.">
      <Field label="Checklist selection rule">
        <Textarea rows={4} value={intake.scope_policy} disabled={readOnly}
          onChange={(event) => update((draftPolicy) => { draftPolicy.sales_intake!.scope_policy = event.target.value; })} />
        <Problem messages={problem('scope_policy')} />
      </Field>
    </Collapsible>
  </div>;
}
