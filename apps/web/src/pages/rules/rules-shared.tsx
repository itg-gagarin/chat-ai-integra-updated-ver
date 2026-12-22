import { useState, type ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Dialog, IconButton, Input, Select, Textarea } from '../../components';
import { cn } from '../../lib';
import { CATEGORIES, CATEGORY_LABEL, LANGUAGES, LANGUAGE_LABEL, type Category, type Language, type PolicyExample, type ValidationIssue } from '../rules-policy.types';

export type PolicyDocument = 'categories' | 'routing' | 'response_policy' | 'fallback' | 'product_routing' | 'sales_intake';

/** The pill colour each category code wears, from the dashboard-wide map in src/ui/category.ts. */
export { CATEGORY_TONE } from '../../ui/category';

/**
 * Highlights the exact input the server complained about. Scoped by document as well as path,
 * because `categories.SALES` means one thing in categories.yaml and another in response-policy.
 */
export function matcher(issues: ValidationIssue[], document: PolicyDocument) {
  return (...fragments: string[]): string[] => issues
    .filter((issue) => issue.document === document && fragments.every((fragment) => issue.path.includes(fragment)))
    .map((issue) => issue.message);
}

export function Problem({ messages }: { messages: string[] }) {
  if (!messages.length) return null;
  return <div className="mt-1 space-y-0.5" role="alert">{messages.map((message, index) =>
    <div key={index} className="text-small leading-[1.4] text-status-red">{message}</div>)}</div>;
}

/**
 * Master–detail: a list on the left, the selected item on the right. Stacks on narrow screens so
 * neither pane needs horizontal scrolling. Clears the top bar and the sticky draft bar when pinned.
 */
export function MasterDetail({ list, detail, listLabel, listWidth = 280 }: { list: ReactNode; detail: ReactNode; listLabel: string; listWidth?: number }) {
  return <div className="grid gap-4 lg:grid-cols-[var(--rules-list)_minmax(0,1fr)]" style={{ ['--rules-list' as string]: `${listWidth}px` }}>
    <nav aria-label={listLabel} className="min-w-0 lg:sticky lg:top-[124px] lg:self-start">{list}</nav>
    <div className="min-w-0">{detail}</div>
  </div>;
}

/** One row in a master list: a small card, selected = stronger hairline and a 3px green edge. */
export function MasterItem({ selected, onSelect, title, meta, badge, lead, testId }: {
  selected: boolean; onSelect(): void; title: ReactNode; meta?: ReactNode; badge?: ReactNode; lead?: ReactNode; testId?: string;
}) {
  return <button type="button" onClick={onSelect} aria-current={selected ? 'true' : undefined} data-testid={testId}
    className={cn('flex w-full flex-col gap-1.5 rounded-md border bg-card p-3 text-left transition-colors duration-fast hover:bg-hover',
      'focus-visible:shadow-focus focus-visible:outline-none',
      selected ? 'border-hairline-strong shadow-[inset_3px_0_0_var(--brand-advance)]' : 'border-hairline')}>
    <span className="flex w-full min-w-0 items-center gap-2">
      {lead}
      <span className="min-w-0 flex-1 truncate text-body font-medium text-ink">{title}</span>
      {badge}
    </span>
    {meta && <span className="block truncate text-small text-muted">{meta}</span>}
  </button>;
}

/** A list of short phrases — the shape most of the classifier vocabulary takes. */
export function PhraseList({ items, onChange, readOnly, placeholder, label }: {
  items: string[]; onChange(next: string[]): void; readOnly: boolean; placeholder: string; label: string;
}) {
  return <div className="space-y-2">
    {items.map((item, index) => <div key={index} className="flex gap-2">
      <Input compact value={item} disabled={readOnly} placeholder={placeholder}
        aria-label={`${label} ${index + 1}`}
        onChange={(event) => onChange(items.map((current, position) => (position === index ? event.target.value : current)))} />
      {!readOnly && <IconButton icon={Trash2} variant="ghost" label={`Remove ${label.toLowerCase()} ${index + 1}`}
        onClick={() => onChange(items.filter((_, position) => position !== index))} />}
    </div>)}
    {!items.length && readOnly && <div className="text-small text-muted">None.</div>}
    {!readOnly && <Button variant="ghost" size="sm" icon={Plus} onClick={() => onChange([...items, ''])}>Add</Button>}
  </div>;
}

/** Worked examples with a language and a reason each, edited inline (used for similar-category pairs). */
export function ExampleRows({ examples, onChange, readOnly, withCategory }: {
  examples: PolicyExample[]; onChange(next: PolicyExample[]): void; readOnly: boolean; withCategory: boolean;
}) {
  const patch = (index: number, part: Partial<PolicyExample>) =>
    onChange(examples.map((example, position) => (position === index ? { ...example, ...part } : example)));

  return <div className="space-y-3">
    {examples.map((example, index) => <div key={index} className="space-y-2 rounded-md border border-hairline p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select compact className="w-auto" value={example.language} disabled={readOnly}
          aria-label={`Language of example ${index + 1}`}
          onChange={(event) => patch(index, { language: event.target.value as Language })}>
          {LANGUAGES.map((language) => <option key={language} value={language}>{LANGUAGE_LABEL[language]}</option>)}
        </Select>
        {withCategory && <Select compact className="w-auto" value={example.category ?? 'SALES'} disabled={readOnly}
          aria-label={`Category of example ${index + 1}`}
          onChange={(event) => patch(index, { category: event.target.value as Category })}>
          {CATEGORIES.map((category) => <option key={category} value={category}>{category} · {CATEGORY_LABEL[category]}</option>)}
        </Select>}
        <div className="flex-1" />
        {!readOnly && <IconButton icon={Trash2} variant="ghost" size={28} label={`Remove example ${index + 1}`}
          onClick={() => onChange(examples.filter((_, position) => position !== index))} />}
      </div>
      <Textarea rows={2} value={example.text} disabled={readOnly}
        aria-label={`Text of example ${index + 1}`}
        placeholder="A message that really came in" onChange={(event) => patch(index, { text: event.target.value })} />
      <Input compact value={example.why} disabled={readOnly}
        aria-label={`Reason for example ${index + 1}`}
        placeholder="Why this example belongs to that category" onChange={(event) => patch(index, { why: event.target.value })} />
    </div>)}
    {!readOnly && <Button variant="ghost" size="sm" icon={Plus}
      onClick={() => onChange([...examples, { text: '', language: 'id', why: '', ...(withCategory ? { category: 'SALES' as Category } : {}) }])}>
      Add example
    </Button>}
  </div>;
}

/**
 * A category's worked examples as chips, as in the mockup. A chip opens the example (text,
 * language, reason) in a dialog; "Add example" opens the same dialog empty. Nothing reaches the
 * draft until the dialog is confirmed, so a cancelled add never leaves an empty example behind.
 */
export function ExampleChips({ examples, onChange, readOnly }: {
  examples: PolicyExample[]; onChange(next: PolicyExample[]): void; readOnly: boolean;
}) {
  const [editing, setEditing] = useState<{ index: number | null; value: PolicyExample } | null>(null);
  const close = () => setEditing(null);
  const commit = () => {
    if (!editing) return;
    onChange(editing.index === null
      ? [...examples, editing.value]
      : examples.map((example, position) => (position === editing.index ? editing.value : example)));
    close();
  };
  const remove = () => {
    if (editing?.index === null || editing === null) return;
    onChange(examples.filter((_, position) => position !== editing.index));
    close();
  };
  const set = (part: Partial<PolicyExample>) => setEditing((current) => (current ? { ...current, value: { ...current.value, ...part } } : current));

  const chip = 'inline-flex max-w-full items-center rounded-md border border-hairline px-2.5 py-1 text-left text-small leading-[1.4] text-ink';
  return <div className="flex flex-wrap items-center gap-1.5">
    {examples.map((example, index) => {
      const tip = [LANGUAGE_LABEL[example.language] ?? example.language, example.why].filter(Boolean).join(' · ');
      return readOnly
        ? <span key={index} className={chip} title={tip}><span className="truncate">{example.text || '(empty)'}</span></span>
        : <button key={index} type="button" title={tip} aria-label={`Edit example ${index + 1}: ${example.text}`}
          data-testid={`rules-example-${index}`}
          className={cn(chip, 'transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus focus-visible:outline-none')}
          onClick={() => setEditing({ index, value: { ...example } })}>
          <span className="truncate">{example.text || '(empty)'}</span>
        </button>;
    })}
    {!examples.length && readOnly && <span className="text-small text-muted">No examples yet.</span>}
    {!readOnly && <Button variant="ghost" size="sm" icon={Plus}
      onClick={() => setEditing({ index: null, value: { text: '', language: 'id', why: '' } })}>Add example</Button>}

    {editing && <Dialog title={editing.index === null ? 'Add example' : 'Edit example'}
      description="A message that really came in, and why it belongs to this category."
      onClose={close}
      footer={<>
        {editing.index !== null && <Button variant="ghost" icon={Trash2} className="mr-auto text-status-red" onClick={remove}>Remove</Button>}
        <Button variant="outline" onClick={close}>Cancel</Button>
        <Button variant="commit" disabled={!editing.value.text.trim()} onClick={commit}>
          {editing.index === null ? 'Add example' : 'Save example'}
        </Button>
      </>}>
      <div className="space-y-4">
        <Textarea label="Message" rows={3} value={editing.value.text} onChange={(event) => set({ text: event.target.value })} />
        <Select label="Language" value={editing.value.language} onChange={(event) => set({ language: event.target.value as Language })}>
          {LANGUAGES.map((language) => <option key={language} value={language}>{LANGUAGE_LABEL[language]}</option>)}
        </Select>
        <Input label="Why it belongs here" value={editing.value.why} onChange={(event) => set({ why: event.target.value })} />
      </div>
    </Dialog>}
  </div>;
}

/** The one-line muted caption at the top of a view, with room for actions on the right. */
export function PaneCaption({ children, actions }: { children?: ReactNode; actions?: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-between gap-3">
    {children && <p className="m-0 min-w-0 max-w-3xl text-body text-muted">{children}</p>}
    {actions}
  </div>;
}

/** A small 12px / 500 heading inside a card body. */
export function SubHeading({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return <div>
    <div className="text-label text-ink">{children}</div>
    {hint && <p className="m-0 mt-1 text-small leading-[1.5] text-muted">{hint}</p>}
  </div>;
}

/** Marks `{name}` / `{number}` as system-filled, so nobody mistakes them for text to replace. */
export function Placeholder({ children }: { children: ReactNode }) {
  return <code className="rounded-xs bg-subtle px-1.5 py-0.5 font-mono text-[11px] text-ink">{children}</code>;
}

/** A message bubble for previews: what the customer would receive. */
export function ReplyBubble({ children }: { children: ReactNode }) {
  return <div className="max-w-md rounded-md border border-hairline bg-subtle px-3 py-2.5 text-body leading-[1.5] text-ink">
    <div className="whitespace-pre-wrap">{children}</div>
  </div>;
}
