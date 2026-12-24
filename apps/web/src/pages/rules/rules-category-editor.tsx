import { useState, type FormEvent } from 'react';
import { Archive, ArchiveRestore, ListChecks, Plus, SlidersHorizontal, Tag, Trash2 } from 'lucide-react';
import { Alert, Button, Card, Collapsible, CountBadge, Dialog, Empty, Field, IconButton, Input, Segmented, Select, StatusPill, Textarea, categoryTone } from '../../components';
import { useCategories } from '../../use-categories';
import { CORE_CATEGORIES, type Category, type Language } from '../rules-policy.types';
import { ExampleChips, ExampleRows, MasterDetail, MasterItem, PhraseList, Problem, SubHeading, matcher } from './rules-shared';
import { ApprovedFactsCard, AutoReplyCard, GeneralReplySettings, MisconductReplyCard, OthersRepliesCard } from './rules-response-editor';
import { TopicList } from './rules-topics';
import { ChecklistCard } from './rules-checklist-card';
import { AccessCard, ForwardToCard, chainFor } from './rules-routing-editor';
import { addCategory, categoryCodeProblem, removeCategory, reportsGoToAudit, toCategoryCode } from './rules-state';
import type { CategoryState, RulesPolicy } from './use-rules-policy';
import { t } from '../../i18n/t.ts';

/** The five prompt-level instructions, hidden behind one disclosure until someone wants them. */
const GUIDANCE = [
  ['subject_precedence', t('What the message is about comes first')],
  ['direction_policy', t('Sales or Supplier')],
  ['purchase_policy', t('Purchases')],
  ['history_usage', t('Use of earlier messages')],
  ['confidence_policy', t('When the AI may be confident')],
] as const;

/** Validation issues that belong to one category, across the three documents a category spans. */
export function categoryIssueCount(state: RulesPolicy, category: Category): number {
  return matcher(state.issues, 'categories')(`definitions.${category}`).length
    + matcher(state.issues, 'response_policy')(`categories.${category}`).length
    + matcher(state.issues, 'routing')(`pic_category.${category}`).length
    + matcher(state.issues, 'routing')(`rules.${Object.keys(state.policy?.routing.behaviour ?? {}).indexOf(category)}.`).length
    + state.issues.filter((issue) => issue.document === 'sales_intake' && new RegExp(`checklists\\.${category}(\\.|$)`).test(issue.path)).length;
}

type Section = 'definition' | 'reply' | 'questions' | 'forward';

/** The categories on the left; the selected one on the right, one part at a time. */
export function RulesCategoryView({ state, category: selected, onCategory, language, onLanguage, onProductRouting, onIntake }: {
  state: RulesPolicy; category: Category; onCategory(next: Category): void;
  language: Language; onLanguage(next: Language): void; onProductRouting(): void; onIntake(): void;
}) {
  const { policy, update, capabilities, draft } = state;
  const [adding, setAdding] = useState(false);
  const [section, setSection] = useState<Section>('definition');
  if (!policy) return null;
  const definitions = policy.categories.definitions;
  // The selected one can disappear: a removed category, or a discarded draft that had it.
  const category = definitions[selected] ? selected : 'SALES';
  const readOnly = !capabilities.edit || !draft;
  const active = Object.keys(definitions).filter((code) => definitions[code]!.active);
  const archived = Object.keys(definitions).filter((code) => !definitions[code]!.active);
  const sections: Array<{ id: Section; label: string }> = [
    { id: 'definition', label: t('What belongs here') }, { id: 'reply', label: t('Reply') },
    ...(category === 'OTHERS' ? [] : [{ id: 'questions' as const, label: t('Questions') }]), { id: 'forward', label: t('Forwarding') },
  ];
  const shown = sections.some((entry) => entry.id === section) ? section : 'definition';

  const item = (code: Category) => {
    const count = categoryIssueCount(state, code);
    const chain = chainFor(state, code);
    const meta = !definitions[code]!.active ? t('Archived')
      : policy.routing.behaviour[code]?.forward === false ? t('Not forwarded')
        : chain === null ? undefined : chain[0] ? chain[0].name : t('No PIC');
    return <MasterItem key={code} selected={category === code} onSelect={() => onCategory(code)}
      testId={`rules-category-${code}`} title={definitions[code]!.label} meta={meta}
      badge={count ? <CountBadge count={count} label={t('{0} to fix', count)} />
        : <StatusPill tone={categoryTone(code)} className="max-w-[120px]"><span className="truncate leading-[1.3]">{code}</span></StatusPill>} />;
  };

  return <><MasterDetail
    listLabel={t('Categories')}
    list={<div className="flex flex-col gap-2">
      {active.map(item)}
      {archived.length > 0 && <div className="px-1 pb-1 pt-3 text-label text-muted">{t('Archived')}</div>}
      {archived.map(item)}
      {!readOnly && <Button variant="outline" icon={Plus} fullWidth data-testid="rules-add-category" onClick={() => setAdding(true)}>{t('Add category')}</Button>}
    </div>}
    detail={<div className="flex flex-col gap-4">
      <Segmented label={t('Part of {0}', category)} value={shown} onChange={setSection} options={sections} className="self-start" />
      {shown === 'definition' && <DefinitionCard state={state} category={category} />}
      {shown === 'reply' && <>
        {policy.response_policy.categories[category]
          ? <AutoReplyCard state={state} category={category} language={language} onLanguage={onLanguage} />
          : <Card><Empty icon={Tag} title={t('Save the draft first')} body={t('The reply of a new category appears after the first save.')} /></Card>}
        {category !== 'OTHERS' && <ApprovedFactsCard state={state} category={category} />}
        {category === 'OTHERS' && <OthersRepliesCard state={state} language={language} onLanguage={onLanguage} />}
        {category === (reportsGoToAudit(definitions) ? 'INTERNAL_AUDIT' : 'HR') && <MisconductReplyCard state={state} language={language} onLanguage={onLanguage} />}
      </>}
      {shown === 'questions' && (category === 'SALES'
        ? <Card><Empty icon={ListChecks} title={t('Sales has its own questions')} action={<Button variant="outline" onClick={onIntake}>{t('Open Sales questions')}</Button>} /></Card>
        : <ChecklistCard state={state} category={category} language={language} onLanguage={onLanguage} />)}
      {shown === 'forward' && <>
        <ForwardToCard state={state} category={category} onProductRouting={onProductRouting} />
        <AccessCard state={state} category={category} />
      </>}
    </div>}
  />
  {adding && <AddCategoryDialog existing={Object.keys(definitions)} onClose={() => setAdding(false)}
    onAdd={(entry) => { update((next) => addCategory(next, entry)); onCategory(entry.code); setSection('definition'); setAdding(false); }} />}
  </>;
}

/** Name, code and the least the AI needs to recognise a new category. It joins the draft only. */
function AddCategoryDialog({ existing, onAdd, onClose }: {
  existing: string[]; onAdd(entry: { code: string; label: string; summary: string; example: string }): void; onClose(): void;
}) {
  const [label, setLabel] = useState('');
  // Follows the name until it is typed by hand.
  const [typedCode, setTypedCode] = useState<string | null>(null);
  const [summary, setSummary] = useState('');
  const [example, setExample] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const code = typedCode ?? toCategoryCode(label);
  const problems = {
    label: label.trim() ? undefined : t('Enter a name.'),
    code: categoryCodeProblem(code, existing) ?? undefined,
    summary: summary.trim() ? undefined : t('Say what kind of message belongs here.'),
    example: example.trim() ? undefined : t('Add one message a customer could send.'),
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!Object.values(problems).some(Boolean)) onAdd({ code, label, summary, example });
  };

  return <Dialog title={t('Add category')} width={520} onClose={onClose}
    description={t('Joins the draft. Live after publishing.')}
    footer={<>
      <Button variant="outline" onClick={onClose}>{t('Cancel')}</Button>
      <Button variant="commit" type="submit" form="add-category-form">{t('Add to draft')}</Button>
    </>}>
    <form id="add-category-form" noValidate onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid gap-3.5 sm:grid-cols-2">
        <Input label={t('Name')} value={label} maxLength={60} placeholder={t('Internal audit')} error={submitted ? problems.label : undefined}
          onChange={(event) => setLabel(event.target.value)} />
        <Input label={t('Code')} mono value={code} maxLength={40} placeholder="INTERNAL_AUDIT"
          hint={t('Permanent once published')}
          error={submitted || typedCode !== null ? problems.code : undefined}
          onChange={(event) => setTypedCode(event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))} />
      </div>
      <Textarea label={t('Description')} rows={2} value={summary} maxLength={300} error={submitted ? problems.summary : undefined}
        placeholder={t('Questions and documents for the internal audit team')}
        onChange={(event) => setSummary(event.target.value)} />
      <Textarea label={t('Example message')} rows={2} value={example} maxLength={300} error={submitted ? problems.example : undefined}
        onChange={(event) => setExample(event.target.value)} />
    </form>
  </Dialog>;
}

/** What the AI looks for: the one-line meaning, examples, and what does and does not belong. */
export function DefinitionCard({ state, category, department = false }: {
  state: CategoryState; category: Category;
  /** On a department's own page: the name and archiving are a super admin's. */
  department?: boolean;
}) {
  const known = useCategories().find((entry) => entry.code === category);
  // Published once means it can only be archived: history keeps its code.
  const published = known !== undefined && known.status !== 'draft';
  const { policy, update, capabilities, draft, issues, overview } = state;
  const problem = matcher(issues, 'categories');
  const readOnly = !capabilities.edit || !draft;
  if (!policy) return null;
  const definition = policy.categories.definitions[category]!;
  const removable = !CORE_CATEGORIES.includes(category) && !published;
  const setDefinition = (part: Partial<typeof definition>) =>
    update((next) => { next.categories.definitions[category] = { ...next.categories.definitions[category]!, ...part }; });

  return <Card title={department ? t('What belongs here') : definition.label} icon={Tag}
    subtitle={department ? t('How the AI recognises your messages') : undefined}
    actions={readOnly || department || CORE_CATEGORIES.includes(category) ? undefined
      : removable
        ? <Button variant="outline" size="sm" icon={Trash2} onClick={() => update((next) => removeCategory(next, category))}>{t('Remove from draft')}</Button>
        : definition.active
          ? <Button variant="outline" size="sm" icon={Archive} onClick={() => setDefinition({ active: false })}>{t('Archive category')}</Button>
          : <Button variant="outline" size="sm" icon={ArchiveRestore} onClick={() => setDefinition({ active: true })}>{t('Restore category')}</Button>}>
    <div className="flex flex-col gap-6">
      {!definition.active && <Alert tone="info" title={t('Archived: new messages are not placed here')} />}
      <Problem messages={[...problem(`definitions.${category}.active`), ...issues.filter((issue) => issue.document === 'categories' && issue.path.endsWith(`definitions.${category}`)).map((issue) => issue.message)]} />
      {!department && <Input label={t('Name')} value={definition.label} maxLength={60} disabled={readOnly} wrapperClassName="max-w-sm"
        error={problem(`definitions.${category}.label`)[0]} onChange={(event) => setDefinition({ label: event.target.value })} />}
      <Field label={t('Description')}>
        <Textarea rows={2} value={definition.summary} disabled={readOnly} placeholder={t('One sentence: what kind of message belongs here')}
          onChange={(event) => setDefinition({ summary: event.target.value })} />
        <Problem messages={problem(`definitions.${category}.summary`)} />
      </Field>
      <div className="flex flex-col gap-2">
        <SubHeading>{t('Example messages')}</SubHeading>
        <ExampleChips examples={definition.examples} readOnly={readOnly}
          onChange={(next) => setDefinition({ examples: next })} />
        <Problem messages={problem(`definitions.${category}.examples`)} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Field label={t('Belongs here')} hint={readOnly ? undefined : t('One per line')}>
          <PhraseList items={definition.includes} readOnly={readOnly} label={t('Belongs here')}
            placeholder={t('A question about price or stock')}
            onChange={(next) => setDefinition({ includes: next })} />
          <Problem messages={problem(`definitions.${category}.includes`)} />
        </Field>
        <Field label={t('Goes to another category')} hint={readOnly ? undefined : t('One per line')}>
          <PhraseList items={definition.excludes} readOnly={readOnly} label={t('Goes to another category')}
            placeholder={t('An offer from a supplier')}
            onChange={(next) => setDefinition({ excludes: next })} />
        </Field>
      </div>
      {category !== 'OTHERS' && <TopicList category={category} topics={definition.topics ?? []} readOnly={readOnly}
        published={new Set(overview?.editable.categories.definitions[category]?.topics?.map((topic) => topic.code) ?? [])}
        problems={[...new Set(problem(`definitions.${category}.topics`))]} onChange={(next) => setDefinition({ topics: next })} />}
    </div>
  </Card>;
}

/** Classifier guidance and reply rules shared by every category. */
export function EveryCategoryCard({ state }: { state: RulesPolicy }) {
  const { policy, update, capabilities, draft, issues } = state;
  const problem = matcher(issues, 'categories');
  const readOnly = !capabilities.edit || !draft;
  if (!policy) return null;
  const categories = policy.categories;

  return <Card title={t('Every category')} icon={SlidersHorizontal}>
    <div className="flex flex-col gap-3">
      <Collapsible id="rules-advanced-guidance"
        title={t('How the AI decides')}>
        <div className="flex flex-col gap-4">
          <Field label={t('Business lines served')}>
            <PhraseList items={categories.business_domains} readOnly={readOnly} label={t('Business line')}
              placeholder={t('For example: wood raw materials')}
              onChange={(next) => update((draftPolicy) => { draftPolicy.categories.business_domains = next; })} />
          </Field>
          <Field label={t('Business contexts served')}>
            <PhraseList items={categories.business_contexts} readOnly={readOnly} label={t('Business context')}
              placeholder={t('For example: procurement of goods')}
              onChange={(next) => update((draftPolicy) => { draftPolicy.categories.business_contexts = next; })} />
          </Field>
          {GUIDANCE.map(([key, label]) => <Field key={key} label={label}>
            <Textarea rows={3} value={categories[key]} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => { draftPolicy.categories[key] = event.target.value; })} />
            <Problem messages={problem(`categories.${key}`)} />
          </Field>)}
        </div>
      </Collapsible>

      <Collapsible id="rules-classifier-vocabulary"
        title={t('Others reasons, warning labels and complaints')}>
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-3">
            <SubHeading>{t('Others reasons')}</SubHeading>
            {Object.entries(categories.others_reasons).map(([key, value]) => <Field key={key} label={<span className="font-mono text-[12px]">{key}</span>}>
              <Textarea rows={2} value={value} disabled={readOnly}
                onChange={(event) => update((draftPolicy) => { draftPolicy.categories.others_reasons[key] = event.target.value; })} />
              <Problem messages={problem(`others_reasons.${key}`)} />
            </Field>)}
          </div>

          <div className="flex flex-col gap-3">
            <SubHeading>{t('Warning labels')}</SubHeading>
            {Object.entries(categories.flags).map(([key, value]) => <Field key={key} label={<span className="font-mono text-[12px]">{key}</span>}>
              <Textarea rows={2} value={value} disabled={readOnly}
                onChange={(event) => update((draftPolicy) => { draftPolicy.categories.flags[key] = event.target.value; })} />
              <Problem messages={problem(`flags.${key}`)} />
            </Field>)}
          </div>

          <Field label={t('When a message counts as a complaint')}
            >
            <Textarea rows={3} value={categories.complaint_policy} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => { draftPolicy.categories.complaint_policy = event.target.value; })} />
            <Problem messages={problem('complaint_policy')} />
          </Field>
        </div>
      </Collapsible>

      <Collapsible id="rules-discriminators"
        title={t('Rules for similar categories')}
        summary={t('{0} pairs that are often confused', categories.discriminators.length)}>
        <DiscriminatorList state={state} readOnly={readOnly} />
      </Collapsible>

      <Collapsible id="rules-global-response"
        title={t('Reply limits and wording')}>
        <GeneralReplySettings state={state} />
      </Collapsible>
    </div>
  </Card>;
}

function DiscriminatorList({ state, readOnly }: { state: RulesPolicy; readOnly: boolean }) {
  const { policy, update, issues } = state;
  const problem = matcher(issues, 'categories');
  const [first, setFirst] = useState<Category>('HR');
  const [second, setSecond] = useState<Category>('OTHERS');
  if (!policy) return null;
  const discriminators = policy.categories.discriminators;

  const definitions = policy.categories.definitions;
  const labelled = (code: Category) => ({ code, label: definitions[code]?.label ?? code });
  const codes = Object.keys(definitions).filter((code) => definitions[code]!.active);
  const exists = discriminators.some((entry) => entry.pair.includes(first) && entry.pair.includes(second));
  const options = codes.map((code) => ({ value: code, label: `${code} · ${labelled(code).label}` }));

  return <div className="flex flex-col gap-4">
    {discriminators.map((discriminator, index) => <div key={index} className="flex flex-col gap-3 rounded-md border border-hairline p-4">
      <div className="flex flex-wrap items-center gap-2 text-body">
        <StatusPill tone={categoryTone(discriminator.pair[0])}>{discriminator.pair[0]}</StatusPill>
        <span className="font-medium text-ink">{labelled(discriminator.pair[0]).label}</span>
        <span className="text-muted">{t('compared with')}</span>
        <StatusPill tone={categoryTone(discriminator.pair[1])}>{discriminator.pair[1]}</StatusPill>
        <span className="font-medium text-ink">{labelled(discriminator.pair[1]).label}</span>
        {!readOnly && discriminators.length > 1 && <span className="ml-auto inline-flex">
          <IconButton icon={Trash2} variant="ghost" size={28} label={t('Remove the rule for {0}', discriminator.pair.join(t(' and ')))}
            onClick={() => update((next) => { next.categories.discriminators.splice(index, 1); })} />
        </span>}
      </div>
      <Field label={t('Telling question')}>
        <Textarea rows={3} value={discriminator.test} disabled={readOnly}
          onChange={(event) => update((next) => { next.categories.discriminators[index]!.test = event.target.value; })} />
        <Problem messages={problem(`discriminators.${index}`)} />
      </Field>
      <ExampleRows examples={discriminator.examples} readOnly={readOnly} categories={discriminator.pair.map(labelled)}
        onChange={(next) => update((draftPolicy) => {
          draftPolicy.categories.discriminators[index]!.examples = next as typeof discriminator.examples;
        })} />
    </div>)}
    {!readOnly && <div className="flex flex-wrap items-end gap-3 rounded-md border border-hairline p-4">
      <Select label={t('Compare')} wrapperClassName="w-full sm:w-56" value={first} options={options} onChange={(event) => setFirst(event.target.value)} />
      <Select label={t('With')} wrapperClassName="w-full sm:w-56" value={second} options={options} onChange={(event) => setSecond(event.target.value)} />
      <Button variant="outline" icon={Plus} disabled={first === second || exists || discriminators.length >= 20}
        onClick={() => update((next) => {
          next.categories.discriminators.push({
            pair: [first, second], test: '',
            examples: [{ text: '', language: 'id', category: first, why: '' }, { text: '', language: 'id', category: second, why: '' }],
          });
        })}>{t('Add rule')}</Button>
      <span className="basis-full text-small text-muted">
        {exists ? t('This pair already has a rule above.') : t('Each rule needs a telling question and one example per category.')}
      </span>
    </div>}
  </div>;
}
