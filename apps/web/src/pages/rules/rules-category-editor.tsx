import { SlidersHorizontal, Tag } from 'lucide-react';
import { Card, Collapsible, CountBadge, Field, StatusPill, Textarea } from '../../components';
import { CATEGORIES, CATEGORY_LABEL, type Category, type Language } from '../rules-policy.types';
import { CATEGORY_TONE, ExampleChips, ExampleRows, MasterDetail, MasterItem, PhraseList, Problem, SubHeading, matcher } from './rules-shared';
import { AutoReplyCard, GeneralReplySettings, MisconductReplyCard, OthersRepliesCard } from './rules-response-editor';
import { ForwardToCard, chainFor } from './rules-routing-editor';
import type { RulesPolicy } from './use-rules-policy';

/** The five prompt-level instructions, hidden behind one disclosure until someone wants them. */
const GUIDANCE = [
  ['subject_precedence', 'What the message is about comes first', 'The AI judges what the sender mainly needs, not just words about buying or complaining.'],
  ['direction_policy', 'Direction of the request: Sales or Supplier', 'Tell apart a sender who wants to buy from Integra and one who offers goods to Integra.'],
  ['purchase_policy', 'Rules about purchases', 'When an intent to buy is Sales and when it is Others.'],
  ['history_usage', 'How conversation history is used', 'History only clarifies words like "that one" or "the one before".'],
  ['confidence_policy', 'When the AI may be confident', 'A message that is too short or only a greeting counts as not clear enough.'],
] as const;

/** Validation issues that belong to one category, across the three documents a category spans. */
export function categoryIssueCount(state: RulesPolicy, category: Category): number {
  return matcher(state.issues, 'categories')(`definitions.${category}`).length
    + matcher(state.issues, 'response_policy')(`categories.${category}`).length
    + matcher(state.issues, 'routing')(`pic_category.${category}`).length;
}

/**
 * Category routing, as in the mockup: the six categories on the left, and on the right everything
 * that decides what happens to the selected one — what the AI looks for (with examples), the
 * auto-reply, and who it is forwarded to. Settings that apply to every category at once sit in
 * one card underneath, each behind a disclosure that says what it is for first.
 */
export function RulesCategoryView({ state, category, onCategory, language, onLanguage, onProductRouting }: {
  state: RulesPolicy; category: Category; onCategory(next: Category): void;
  language: Language; onLanguage(next: Language): void; onProductRouting(): void;
}) {
  const { policy } = state;
  if (!policy) return null;

  return <MasterDetail
    listLabel="Categories"
    list={<div className="flex flex-col gap-2">
      <div className="px-1 pb-1 text-label text-muted">Categories</div>
      {CATEGORIES.map((code) => {
        const count = categoryIssueCount(state, code);
        const chain = chainFor(state, code);
        const meta = chain === null ? undefined : chain[0] ? `Forward to ${chain[0].name}` : 'No active PIC';
        return <MasterItem key={code} selected={category === code} onSelect={() => onCategory(code)}
          testId={`rules-category-${code}`}
          lead={<StatusPill tone={CATEGORY_TONE[code]}>{code}</StatusPill>}
          title={CATEGORY_LABEL[code]} meta={meta}
          badge={<CountBadge count={count} label={`${count} to fix`} />} />;
      })}
    </div>}
    detail={<div className="flex flex-col gap-4">
      <DefinitionCard state={state} category={category} />
      <div className="grid gap-4 xl:grid-cols-2">
        <AutoReplyCard state={state} category={category} language={language} onLanguage={onLanguage} />
        <ForwardToCard state={state} category={category} onProductRouting={onProductRouting} />
      </div>
      {category === 'OTHERS' && <OthersRepliesCard state={state} language={language} onLanguage={onLanguage} />}
      {category === 'HR' && <MisconductReplyCard state={state} language={language} onLanguage={onLanguage} />}
      <EveryCategoryCard state={state} />
    </div>}
  />;
}

/** What the AI looks for: the one-line meaning, examples, and what does and does not belong. */
function DefinitionCard({ state, category }: { state: RulesPolicy; category: Category }) {
  const { policy, update, capabilities, draft, issues } = state;
  const problem = matcher(issues, 'categories');
  const readOnly = !capabilities.edit || !draft;
  if (!policy) return null;
  const definition = policy.categories.definitions[category];
  const setDefinition = (part: Partial<typeof definition>) =>
    update((next) => { next.categories.definitions[category] = { ...next.categories.definitions[category], ...part }; });

  return <Card title={`${category} · ${CATEGORY_LABEL[category]}`} icon={Tag}
    subtitle="What the AI looks for to place a message here. The code is permanent; history and reports use it.">
    <div className="flex flex-col gap-4">
      <Field label="Description" hint="One sentence: what kind of message belongs here.">
        <Textarea rows={2} value={definition.summary} disabled={readOnly}
          onChange={(event) => setDefinition({ summary: event.target.value })} />
        <Problem messages={problem(`definitions.${category}.summary`)} />
      </Field>

      <div className="flex flex-col gap-2">
        <SubHeading>Example messages the AI should place here</SubHeading>
        <ExampleChips examples={definition.examples} readOnly={readOnly}
          onChange={(next) => setDefinition({ examples: next })} />
        <Problem messages={problem(`definitions.${category}.examples`)} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Field label="Belongs here" hint="Things that clearly belong to this category.">
          <PhraseList items={definition.includes} readOnly={readOnly} label="Belongs here"
            placeholder="For example: a question about price or stock"
            onChange={(next) => setDefinition({ includes: next })} />
          <Problem messages={problem(`definitions.${category}.includes`)} />
        </Field>
        <Field label="Does not belong here" hint="Similar things that should go to another category.">
          <PhraseList items={definition.excludes} readOnly={readOnly} label="Does not belong here"
            placeholder="For example: an offer from a supplier"
            onChange={(next) => setDefinition({ excludes: next })} />
        </Field>
      </div>
    </div>
  </Card>;
}

/** Classifier guidance and reply rules shared by all six categories. */
function EveryCategoryCard({ state }: { state: RulesPolicy }) {
  const { policy, update, capabilities, draft, issues } = state;
  const problem = matcher(issues, 'categories');
  const readOnly = !capabilities.edit || !draft;
  if (!policy) return null;
  const categories = policy.categories;

  return <Card title="Settings for every category" icon={SlidersHorizontal}
    subtitle="Classifier guidance and reply rules that apply to all six categories at once">
    <div className="flex flex-col gap-3">
      <Collapsible id="rules-advanced-guidance"
        title="Advanced classification guidance"
        summary="General instructions for every category: what is judged first, how to tell the direction of a request, and when the AI may be confident. Change them only when classification keeps missing in the same way.">
        <div className="flex flex-col gap-4">
          <Field label="Business lines served" hint="Product and material keywords that are Integra's business.">
            <PhraseList items={categories.business_domains} readOnly={readOnly} label="Business line"
              placeholder="For example: wood raw materials"
              onChange={(next) => update((draftPolicy) => { draftPolicy.categories.business_domains = next; })} />
          </Field>
          <Field label="Business contexts served" hint="Kinds of matters that are reasonably addressed to Integra.">
            <PhraseList items={categories.business_contexts} readOnly={readOnly} label="Business context"
              placeholder="For example: procurement of goods"
              onChange={(next) => update((draftPolicy) => { draftPolicy.categories.business_contexts = next; })} />
          </Field>
          {GUIDANCE.map(([key, label, hint]) => <Field key={key} label={label} hint={hint}>
            <Textarea rows={3} value={categories[key]} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => { draftPolicy.categories[key] = event.target.value; })} />
            <Problem messages={problem(`categories.${key}`)} />
          </Field>)}
        </div>
      </Collapsible>

      <Collapsible id="rules-classifier-vocabulary"
        title="Others reasons, warning labels and complaints"
        summary="What the AI reads to sort the six Others reasons and the six warning labels. The reasons and labels themselves are locked; only their explanations can change.">
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-3">
            <SubHeading hint={<>Only <strong className="font-medium text-ink">outside the product line</strong> and{' '}
              <strong className="font-medium text-ink">file without a caption</strong> get a reply. The other four are always
              silent and only forwarded.</>}>Six Others reasons</SubHeading>
            {Object.entries(categories.others_reasons).map(([key, value]) => <Field key={key} label={<span className="font-mono text-[12px]">{key}</span>}>
              <Textarea rows={2} value={value} disabled={readOnly}
                onChange={(event) => update((draftPolicy) => { draftPolicy.categories.others_reasons[key] = event.target.value; })} />
              <Problem messages={problem(`others_reasons.${key}`)} />
            </Field>)}
          </div>

          <div className="flex flex-col gap-3">
            <SubHeading hint={<>Two labels change what happens, and both are locked by the system.{' '}
              <strong className="font-medium text-ink">employee_inquiry</strong> (an outsider asking about a specific employee)
              gets only the approved HR wording, with no PIC contact.{' '}
              <strong className="font-medium text-ink">misconduct_report</strong> is always HR, goes to the misconduct team, and
              gets an AI reply that follows its approved text, with no PIC contact; it wins when both are set. The others never change where a message
              goes.</>}>Six warning labels</SubHeading>
            {Object.entries(categories.flags).map(([key, value]) => <Field key={key} label={<span className="font-mono text-[12px]">{key}</span>}>
              <Textarea rows={2} value={value} disabled={readOnly}
                onChange={(event) => update((draftPolicy) => { draftPolicy.categories.flags[key] = event.target.value; })} />
              <Problem messages={problem(`flags.${key}`)} />
            </Field>)}
          </div>

          <Field label="When a message counts as a complaint"
            hint="Sets the reply tone, and keeps the message out of the Sales checklist.">
            <Textarea rows={3} value={categories.complaint_policy} disabled={readOnly}
              onChange={(event) => update((draftPolicy) => { draftPolicy.categories.complaint_policy = event.target.value; })} />
            <Problem messages={problem('complaint_policy')} />
          </Field>
        </div>
      </Collapsible>

      <Collapsible id="rules-discriminators"
        title="Rules for similar categories"
        summary={`${categories.discriminators.length} pairs of categories that are often confused, each with one telling question and examples. Useful when certain messages keep landing in the wrong category.`}>
        <DiscriminatorList state={state} readOnly={readOnly} />
      </Collapsible>

      <Collapsible id="rules-global-response"
        title="General reply settings"
        summary="Length limits, emoji, the complaint tone, content rules and the PIC contact line format. Applies to every category.">
        <GeneralReplySettings state={state} />
      </Collapsible>
    </div>
  </Card>;
}

function DiscriminatorList({ state, readOnly }: { state: RulesPolicy; readOnly: boolean }) {
  const { policy, update, issues } = state;
  const problem = matcher(issues, 'categories');
  if (!policy) return null;
  const discriminators = policy.categories.discriminators;

  return <div className="flex flex-col gap-4">
    {discriminators.map((discriminator, index) => <div key={index} className="flex flex-col gap-3 rounded-md border border-hairline p-4">
      <div className="flex flex-wrap items-center gap-2 text-body">
        <StatusPill tone={CATEGORY_TONE[discriminator.pair[0]]}>{discriminator.pair[0]}</StatusPill>
        <span className="font-medium text-ink">{CATEGORY_LABEL[discriminator.pair[0]]}</span>
        <span className="text-muted">compared with</span>
        <StatusPill tone={CATEGORY_TONE[discriminator.pair[1]]}>{discriminator.pair[1]}</StatusPill>
        <span className="font-medium text-ink">{CATEGORY_LABEL[discriminator.pair[1]]}</span>
      </div>
      <Field label="Telling question">
        <Textarea rows={3} value={discriminator.test} disabled={readOnly}
          onChange={(event) => update((next) => { next.categories.discriminators[index]!.test = event.target.value; })} />
        <Problem messages={problem(`discriminators.${index}`)} />
      </Field>
      <ExampleRows examples={discriminator.examples} readOnly={readOnly} withCategory
        onChange={(next) => update((draftPolicy) => {
          draftPolicy.categories.discriminators[index]!.examples = next as typeof discriminator.examples;
        })} />
    </div>)}
  </div>;
}
