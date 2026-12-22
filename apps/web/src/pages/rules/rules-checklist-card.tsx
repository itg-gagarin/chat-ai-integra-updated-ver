import { ArrowDown, ArrowUp, ListChecks, Plus, Trash2 } from 'lucide-react';
import { Alert, Button, Card, Collapsible, Field, IconButton, Input, Segmented, Textarea, Toggle } from '../../components';
import { LANGUAGES, LANGUAGE_LABEL, type Category, type Language } from '../rules-policy.types';
import { MAX_CHECKLIST_QUESTIONS, questionKey } from './rules-state';
import { Problem, SubHeading, matcher } from './rules-shared';
import type { RulesPolicy } from './use-rules-policy';

/** The approved lines around the questions, in the order the customer meets them. */
const LINES: Array<[string, string, string]> = [
  ['opening', 'Opening line', 'Comes before the first question.'],
  ['follow_up', 'Linking line', 'Comes before every later question.'],
  ['handover', 'When the details are complete', 'Sent when every question has an answer.'],
  ['handover_early', 'When handed over early', 'Used when the customer asks for a person, stops replying, or the question limit is reached.'],
];

const blank = () => ({ id: '', en: '', zh: '' });

/**
 * What this category's customers are asked before the message goes to its PIC (2026-12-22). SALES
 * has a longer list of its own under Sales intake; Others has none, because nobody knows yet what
 * those messages are about.
 */
export function ChecklistCard({ state, category, language, onLanguage }: {
  state: RulesPolicy; category: Category; language: Language; onLanguage(next: Language): void;
}) {
  const { policy, update, capabilities, draft, issues, overview } = state;
  const readOnly = !capabilities.edit || !draft;
  if (!policy?.sales_intake || category === 'SALES' || category === 'OTHERS') return null;
  const intake = policy.sales_intake;
  const checklist = intake.checklists[category];
  const fields = checklist?.fields ?? [];
  const at = `checklists.${category}`;
  const problem = matcher(issues, 'sales_intake');
  // An answer is stored under its question's key, so a published key never changes again.
  const published = new Set(overview?.editable.sales_intake?.checklists[category]?.fields.map((field) => field.key) ?? []);

  /** Runs on the draft's own copy, created with the standard lines the first time it is needed. */
  const edit = (recipe: (own: NonNullable<typeof checklist>) => void) => update((next) => {
    const lists = next.sales_intake!.checklists;
    lists[category] ??= { enabled: false, fields: [], messages: structuredClone(next.sales_intake!.checklist_messages) };
    recipe(lists[category]!);
  });
  const add = (own: NonNullable<typeof checklist>) => own.fields.push({ key: questionKey('', own.fields.map((field) => field.key)), label: '', questions: blank() });

  return <Card title="Questions before forwarding" icon={ListChecks} data-testid={`rules-checklist-${category}`}
    subtitle="What the assistant asks first, so the PIC gets the message with the answers"
    actions={checklist && <Segmented size="sm" label="Language of the questions" value={language} onChange={onLanguage}
      options={LANGUAGES.map((code) => ({ id: code, label: LANGUAGE_LABEL[code] }))} />}>
    <div className="flex flex-col gap-4">
      <Toggle checked={checklist?.enabled ?? false} disabled={readOnly} label={`Ask ${category} customers these questions first`}
        hint="Sent as written, one after another. A complaint or a message with a warning label skips them and is forwarded at once."
        onChange={(next) => update((draftPolicy) => {
          const lists = draftPolicy.sales_intake!.checklists;
          lists[category] ??= { enabled: false, fields: [], messages: structuredClone(draftPolicy.sales_intake!.checklist_messages) };
          lists[category]!.enabled = next;
          if (!next) return;
          if (!lists[category]!.fields.length) add(lists[category]!);
          // The questions are the auto-reply, and the answers only ever reach a PIC in the forward.
          draftPolicy.routing.behaviour[category]!.auto_reply = true;
          draftPolicy.routing.behaviour[category]!.forward = true;
        })} />
      <Problem messages={issues.filter((issue) => issue.document === 'sales_intake'
        && (issue.path.endsWith(at) || issue.path.endsWith(`${at}.fields`))).map((issue) => issue.message)} />
      {checklist?.enabled && <Alert tone="info" title="Auto-reply and forwarding stay on for this category">
        The PIC receives the message once every question is answered, after {intake.limits.max_ask_turns} question
        turns, or after {intake.limits.idle_handover_hours} hours without a reply. These limits are shared with Sales
        and are set under Sales intake.
      </Alert>}

      {checklist && <>
        <div className="flex flex-col gap-3">
          {fields.map((field, index) => <div key={index} className="flex flex-col gap-2 rounded-md border border-hairline p-3">
            <div className="flex items-start gap-2">
              <Input compact wrapperClassName="min-w-0 flex-1" value={field.label} maxLength={80} disabled={readOnly}
                aria-label={`Name of question ${index + 1}`} placeholder="Short name the PIC sees, such as Company name"
                onChange={(event) => edit((own) => {
                  const target = own.fields[index]!;
                  target.label = event.target.value;
                  if (!published.has(target.key)) {
                    target.key = questionKey(target.label, own.fields.filter((_, position) => position !== index).map((entry) => entry.key));
                  }
                })} />
              {!readOnly && <div className="flex flex-none gap-1">
                <IconButton icon={ArrowUp} variant="ghost" label={`Move question ${index + 1} up`} disabled={index === 0}
                  onClick={() => edit((own) => { own.fields.splice(index - 1, 0, ...own.fields.splice(index, 1)); })} />
                <IconButton icon={ArrowDown} variant="ghost" label={`Move question ${index + 1} down`} disabled={index === fields.length - 1}
                  onClick={() => edit((own) => { own.fields.splice(index + 1, 0, ...own.fields.splice(index, 1)); })} />
                <IconButton icon={Trash2} variant="ghost" label={`Remove question ${index + 1}`}
                  onClick={() => edit((own) => { own.fields.splice(index, 1); })} />
              </div>}
            </div>
            <Textarea rows={2} value={field.questions[language]} disabled={readOnly} aria-label={`Question ${index + 1} in ${LANGUAGE_LABEL[language]}`}
              placeholder={`The question in ${LANGUAGE_LABEL[language]}`}
              onChange={(event) => edit((own) => { own.fields[index]!.questions[language] = event.target.value; })} />
            {LANGUAGES.some((code) => !field.questions[code].trim()) && <p className="m-0 text-small text-muted">
              Still empty in {LANGUAGES.filter((code) => !field.questions[code].trim()).map((code) => LANGUAGE_LABEL[code]).join(', ')}. Every language needs its own wording.
            </p>}
            {!field.label.trim() && <p className="m-0 text-small text-muted">Give the question a name first.</p>}
            {/* The API's own words for an empty text add nothing to the two lines above. */}
            {field.label.trim() && LANGUAGES.every((code) => field.questions[code].trim()) && <Problem messages={[...new Set(problem(`${at}.fields.${index}.`))]} />}
          </div>)}
          {!fields.length && <p className="m-0 text-small text-muted">No questions yet.</p>}
          {!readOnly && (fields.length < MAX_CHECKLIST_QUESTIONS
            ? <div><Button variant="outline" size="sm" icon={Plus} onClick={() => edit(add)}>Add question</Button></div>
            : <p className="m-0 text-small text-muted">A category can ask at most {MAX_CHECKLIST_QUESTIONS} questions.</p>)}
          {fields.length > intake.limits.max_ask_turns * intake.limits.max_questions_per_message && <p className="m-0 text-small text-status-amber-text">
            The limit of {intake.limits.max_ask_turns} question turns is reached before the last question is asked.
          </p>}
        </div>

        <Collapsible id={`rules-checklist-lines-${category}`} title="Opening and closing lines"
          summary="The standard wording works for most categories.">
          <div className="flex flex-col gap-4">
            <SubHeading>{LANGUAGE_LABEL[language]}</SubHeading>
            {LINES.map(([key, label, hint]) => <Field key={key} label={label} hint={hint}>
              <Textarea rows={2} value={checklist.messages[key]?.[language] ?? ''} disabled={readOnly}
                onChange={(event) => edit((own) => { own.messages[key]![language] = event.target.value; })} />
              <Problem messages={problem(`${at}.messages.${key}.${language}`)} />
            </Field>)}
          </div>
        </Collapsible>
      </>}
    </div>
  </Card>;
}
