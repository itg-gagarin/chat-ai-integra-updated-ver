import { ArrowDown, ArrowUp, ListChecks, Plus, Trash2 } from 'lucide-react';
import { Button, Card, Collapsible, Field, IconButton, Input, Segmented, Textarea, Toggle } from '../../components';
import { LANGUAGES, LANGUAGE_LABEL, type Category, type Language } from '../rules-policy.types';
import { MAX_CHECKLIST_QUESTIONS, plainMessage, questionKey } from './rules-state';
import { Problem, matcher } from './rules-shared';
import type { CategoryState } from './use-rules-policy';
import { t } from '../../i18n/t.ts';

/** The approved lines around the questions, in the order the customer meets them. */
const LINES: Array<[string, string, string]> = [
  ['opening', t('Before the first question'), ''],
  ['follow_up', t('Before each next question'), ''],
  ['handover', t('When all questions are answered'), ''],
  ['handover_early', t('When it ends early'), t('The customer asked for a person or stopped replying')],
];

const blank = () => ({ id: '', en: '', zh: '' });

/**
 * What this category's customers are asked before the message goes to its PIC (2026-12-22). SALES
 * has a longer list of its own under Sales intake; Others has none, because nobody knows yet what
 * those messages are about.
 */
export function ChecklistCard({ state, category, language, onLanguage }: {
  state: CategoryState; category: Category; language: Language; onLanguage(next: Language): void;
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

  return <Card title={t('Questions before forwarding')} icon={ListChecks} data-testid={`rules-checklist-${category}`}
    subtitle={category === 'INTERNAL_AUDIT' ? t('The AI asks one at a time when someone reports misconduct on WhatsApp. Forwarded with the answers, or after 1 hour without a reply')
      : checklist?.enabled ? t('The AI asks one at a time. Forwarded with the answers, or after {0} hours without a reply', intake.limits.idle_handover_hours) : t('Asked before the message goes to the PIC')}>
    <div className="flex flex-col gap-5">
      <Toggle checked={checklist?.enabled ?? false} disabled={readOnly} label={t('Ask these questions first')}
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
        && (issue.path.endsWith(at) || issue.path.endsWith(`${at}.fields`))).map((issue) => plainMessage(issue.message))} />

      {checklist && <>
        <div className="flex flex-col gap-3">
          {fields.map((field, index) => <div key={index} className="flex flex-col gap-3 rounded-md border border-hairline p-4">
            <div className="flex items-start gap-2">
              <Input compact wrapperClassName="min-w-0 flex-1" value={field.label} maxLength={80} disabled={readOnly}
                aria-label={t('Name of question {0}', index + 1)} placeholder={t('Name, such as Company name')}
                onChange={(event) => edit((own) => {
                  const target = own.fields[index]!;
                  target.label = event.target.value;
                  if (!published.has(target.key)) {
                    target.key = questionKey(target.label, own.fields.filter((_, position) => position !== index).map((entry) => entry.key));
                  }
                })} />
              {!readOnly && <div className="flex flex-none gap-1">
                <IconButton icon={ArrowUp} variant="ghost" label={t('Move question {0} up', index + 1)} disabled={index === 0}
                  onClick={() => edit((own) => { own.fields.splice(index - 1, 0, ...own.fields.splice(index, 1)); })} />
                <IconButton icon={ArrowDown} variant="ghost" label={t('Move question {0} down', index + 1)} disabled={index === fields.length - 1}
                  onClick={() => edit((own) => { own.fields.splice(index + 1, 0, ...own.fields.splice(index, 1)); })} />
                <IconButton icon={Trash2} variant="ghost" label={t('Remove question {0}', index + 1)}
                  onClick={() => edit((own) => { own.fields.splice(index, 1); })} />
              </div>}
            </div>
            <Textarea rows={2} value={field.questions.id} disabled={readOnly} aria-label={t('What to ask, question {0}', index + 1)}
              placeholder={t('What to ask. The AI writes the sentence in the customer\'s language')}
              onChange={(event) => edit((own) => { own.fields[index]!.questions.id = event.target.value; })} />
            {!field.questions.id.trim() && <p className="m-0 text-small text-muted">{t('Needs what to ask')}</p>}
            {!field.label.trim() && <p className="m-0 text-small text-muted">{t('Needs a name')}</p>}
            {/* The API's own words for an empty text add nothing to the two lines above. */}
            {field.label.trim() && field.questions.id.trim() && <Problem messages={[...new Set(problem(`${at}.fields.${index}.`))]} />}
          </div>)}
          {!fields.length && <p className="m-0 text-small text-muted">{t('No questions yet.')}</p>}
          {!readOnly && (fields.length < MAX_CHECKLIST_QUESTIONS
            ? <div><Button variant="outline" size="sm" icon={Plus} onClick={() => edit(add)}>{t('Add question')}</Button></div>
            : <p className="m-0 text-small text-muted">{t('A category can ask at most')}{' '}{MAX_CHECKLIST_QUESTIONS}{' '}{t('questions.')}</p>)}
        </div>

        <Collapsible id={`rules-checklist-lines-${category}`} title={t('Backup text')} summary={t('Sent only when the AI cannot write a reply')}>
          <div className="flex flex-col gap-4">
            <div><Segmented size="sm" label={t('Language of the backup text')} value={language} onChange={onLanguage}
              options={LANGUAGES.map((code) => ({ id: code, label: LANGUAGE_LABEL[code] }))} /></div>
            {language !== 'id' && fields.map((field, index) => <Field key={field.key} label={field.label}>
              <Textarea rows={2} value={field.questions[language]} disabled={readOnly} placeholder={field.questions.id}
                onChange={(event) => edit((own) => { own.fields[index]!.questions[language] = event.target.value; })} />
            </Field>)}
            {LINES.map(([key, label, hint]) => <Field key={key} label={label} hint={hint || undefined}>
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
