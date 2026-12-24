import { useState, type ReactNode } from 'react';
import { ChevronsUpDown, Plus, Trash2 } from 'lucide-react';
import { Button, Dialog, IconButton, Input, Select, Textarea } from '../../components';
import { cn } from '../../lib';
import { plainMessage } from './rules-state';
import { LANGUAGES, LANGUAGE_LABEL, type Category, type Language, type PolicyExample, type ValidationIssue } from '../rules-policy.types';
import { t } from '../../i18n/t.ts';

export type PolicyDocument = 'categories' | 'routing' | 'response_policy' | 'fallback' | 'product_routing' | 'sales_intake';

/**
 * Highlights the exact input the server complained about. Scoped by document as well as path,
 * because `categories.SALES` means one thing in categories.yaml and another in response-policy.
 */
export function matcher(issues: ValidationIssue[], document: PolicyDocument) {
  return (...fragments: string[]): string[] => issues
    .filter((issue) => issue.document === document && fragments.every((fragment) => issue.path.includes(fragment)))
    .map((issue) => plainMessage(issue.message));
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
export function MasterDetail({ list, detail, listLabel, current, listWidth = 280 }: {
  list: ReactNode; detail: ReactNode; listLabel: string;
  /** Name of the selected item: what the folded list shows on a phone. */
  current?: string; listWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  return <div className="grid gap-4 lg:gap-6 lg:grid-cols-[var(--rules-list)_minmax(0,1fr)]" style={{ ['--rules-list' as string]: `${listWidth}px` }}>
    {/* Under `lg` the list folds behind its name, or the chosen one would start a screen further down. */}
    <Button variant="outline" iconRight={ChevronsUpDown} aria-expanded={open} aria-label={current ? `${listLabel}: ${current}` : undefined} className="justify-between lg:hidden" onClick={() => setOpen(!open)}>{current ?? listLabel}</Button>
    <nav aria-label={listLabel} onClick={(event) => { if ((event.target as HTMLElement).closest('[data-master-item]')) setOpen(false); }}
      className={cn('min-w-0 lg:sticky lg:top-[124px] lg:self-start', !open && 'max-lg:hidden')}>{list}</nav>
    <div className="min-w-0">{detail}</div>
  </div>;
}

/** One row in a master list, selected = a green fill, as in Settings. */
export function MasterItem({ selected, onSelect, title, meta, badge, lead, testId }: {
  selected: boolean; onSelect(): void; title: ReactNode; meta?: ReactNode; badge?: ReactNode; lead?: ReactNode; testId?: string;
}) {
  return <button type="button" data-master-item onClick={onSelect} aria-current={selected ? 'true' : undefined} data-testid={testId}
    className={cn('flex w-full flex-col gap-0.5 rounded-sm px-3 py-2 text-left transition-colors duration-fast',
      'focus-visible:shadow-focus focus-visible:outline-none',
      selected ? 'bg-tint-strong' : 'hover:bg-hover')}>
    <span className="flex w-full min-w-0 items-center gap-2">
      {lead}
      <span className="min-w-0 flex-1 truncate text-body font-medium text-ink">{title}</span>
      {badge}
    </span>
    {meta && <span className={cn('block truncate text-small text-muted', lead && 'pl-[18px]')}>{meta}</span>}
  </button>;
}

/** A list of short phrases, typed one per line. Empty lines are dropped when it is saved. */
export function PhraseList({ items, onChange, readOnly, placeholder, label }: {
  items: string[]; onChange(next: string[]): void; readOnly: boolean; placeholder: string; label: string;
}) {
  const text = items.map((item) => item.replace(/\s*\n\s*/g, ' ')).join('\n');
  const rows = items.reduce((total, item) => total + Math.max(1, Math.ceil(item.length / 60)), 0);
  return <Textarea value={text} rows={Math.min(14, Math.max(3, rows + (readOnly ? 0 : 1)))} disabled={readOnly} placeholder={placeholder}
    className="[field-sizing:content] min-h-24 max-h-80" aria-label={t('{0}, one per line', label)} onChange={(event) => onChange(event.target.value ? event.target.value.split('\n') : [])} />;
}

/** Worked examples with a language and a reason each, edited inline (used for similar-category pairs). */
export function ExampleRows({ examples, onChange, readOnly, categories }: {
  examples: PolicyExample[]; onChange(next: PolicyExample[]): void; readOnly: boolean;
  /** The two categories being told apart, to pick from for each example. */
  categories: ReadonlyArray<{ code: Category; label: string }>;
}) {
  const patch = (index: number, part: Partial<PolicyExample>) =>
    onChange(examples.map((example, position) => (position === index ? { ...example, ...part } : example)));

  return <div className="space-y-3">
    {examples.map((example, index) => <div key={index} className="space-y-2 rounded-md border border-hairline p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select compact className="w-auto" value={example.language} disabled={readOnly}
          aria-label={t('Language of example {0}', index + 1)}
          onChange={(event) => patch(index, { language: event.target.value as Language })}>
          {LANGUAGES.map((language) => <option key={language} value={language}>{LANGUAGE_LABEL[language]}</option>)}
        </Select>
        <Select compact className="w-auto" value={example.category ?? categories[0]?.code} disabled={readOnly}
          aria-label={t('Category of example {0}', index + 1)}
          onChange={(event) => patch(index, { category: event.target.value as Category })}>
          {categories.map((category) => <option key={category.code} value={category.code}>{category.code} · {category.label}</option>)}
        </Select>
        <div className="flex-1" />
        {!readOnly && <IconButton icon={Trash2} variant="ghost" size={28} label={t('Remove example {0}', index + 1)}
          onClick={() => onChange(examples.filter((_, position) => position !== index))} />}
      </div>
      <Textarea rows={2} value={example.text} disabled={readOnly}
        aria-label={t('Text of example {0}', index + 1)}
        placeholder={t('A message that really came in')} onChange={(event) => patch(index, { text: event.target.value })} />
      <Input compact value={example.why} disabled={readOnly}
        aria-label={t('Reason for example {0}', index + 1)}
        placeholder={t('Why this example belongs to that category')} onChange={(event) => patch(index, { why: event.target.value })} />
    </div>)}
    {!readOnly && <Button variant="ghost" size="sm" icon={Plus}
      onClick={() => onChange([...examples, { text: '', language: 'id', why: '', category: categories[0]?.code }])}>{t('Add example')}</Button>}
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
        : <button key={index} type="button" title={tip} aria-label={t('Edit example {0}: {1}', index + 1, example.text)}
          data-testid={`rules-example-${index}`}
          className={cn(chip, 'transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus focus-visible:outline-none')}
          onClick={() => setEditing({ index, value: { ...example } })}>
          <span className="truncate">{example.text || '(empty)'}</span>
        </button>;
    })}
    {!examples.length && readOnly && <span className="text-small text-muted">{t('No examples yet.')}</span>}
    {!readOnly && <Button variant="ghost" size="sm" icon={Plus}
      onClick={() => setEditing({ index: null, value: { text: '', language: 'id', why: '' } })}>{t('Add example')}</Button>}

    {editing && <Dialog title={editing.index === null ? t('Add example') : t('Edit example')}
      onClose={close}
      footer={<>
        {editing.index !== null && <Button variant="ghost" icon={Trash2} className="mr-auto text-status-red" onClick={remove}>{t('Remove')}</Button>}
        <Button variant="outline" onClick={close}>{t('Cancel')}</Button>
        <Button variant="commit" disabled={!editing.value.text.trim()} onClick={commit}>
          {editing.index === null ? t('Add example') : t('Save example')}
        </Button>
      </>}>
      <div className="space-y-4">
        <Textarea label={t('Message')} rows={3} value={editing.value.text} onChange={(event) => set({ text: event.target.value })} />
        <Select label={t('Language')} value={editing.value.language} onChange={(event) => set({ language: event.target.value as Language })}>
          {LANGUAGES.map((language) => <option key={language} value={language}>{LANGUAGE_LABEL[language]}</option>)}
        </Select>
        <Input label={t('Why it belongs here')} value={editing.value.why} onChange={(event) => set({ why: event.target.value })} />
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
