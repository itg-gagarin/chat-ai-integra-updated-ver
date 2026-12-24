import { Children, Fragment, isValidElement, useId, type ChangeEvent, type ComponentProps, type ReactNode } from 'react';
import { Select as RadixSelect, Switch, Tabs as RadixTabs, ToggleGroup } from 'radix-ui';
import { Check, ChevronDown, ChevronUp, type LucideIcon } from 'lucide-react';
import { cn } from '../lib';
import { t } from '../i18n/t.ts';

// Shared by every form in the dashboard. The rule-policy editor in particular depends on them: its
// whole point is that a non-engineer fills in fields rather than editing YAML.

export interface FieldProps {
  /** 12px / 500 label above the control. */
  label?: ReactNode;
  /** 12px muted line below the control. Hidden while `error` is set. */
  hint?: ReactNode;
  /** 12px red line below the control; replaces the hint. */
  error?: ReactNode;
  /**
   * The id of the control. With it, Field renders a `<div>` and a `<label htmlFor>`. Without it,
   * the whole Field is the `<label>` (the old behaviour), which associates the first control inside.
   */
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}

/** Label + control + hint/error, 6px apart. */
export function Field({ label, hint, error, htmlFor, children, className }: FieldProps) {
  const labelText = label !== undefined && label !== null && label !== false
    ? <span className="block text-label text-ink">{label}</span> : null;
  const below = error
    ? <span role="alert" className="block text-small leading-[1.4] text-status-red">{error}</span>
    : hint ? <span className="block text-small leading-[1.4] text-muted">{hint}</span> : null;
  if (htmlFor) {
    return <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {labelText && <label htmlFor={htmlFor}>{labelText}</label>}
      {children}
      {below}
    </div>;
  }
  return <label className={cn('flex min-w-0 flex-col gap-1.5', className)}>
    {labelText}
    {children}
    {below}
  </label>;
}

interface ControlExtras {
  /** Wraps the control in a Field with this label. */
  label?: ReactNode;
  hint?: ReactNode;
  /** Red border, `aria-invalid`, and the message under the control. */
  error?: ReactNode;
  /** IBM Plex Mono 12px, for raw codes and numbers (phone numbers, IDs). */
  mono?: boolean;
  /** 32px instead of 36px, for toolbars and table filters. */
  compact?: boolean;
  /** Class for the Field wrapper when `label`/`hint`/`error` is set. */
  wrapperClassName?: string;
}

function withField(control: ReactNode, id: string, { label, hint, error, wrapperClassName }: ControlExtras) {
  if (label === undefined && hint === undefined && error === undefined) return control;
  return <Field label={label} hint={hint} error={error} htmlFor={id} className={wrapperClassName}>{control}</Field>;
}

export interface InputProps extends Omit<ComponentProps<'input'>, 'size'>, ControlExtras {
  /** Lucide icon inside the box on the left (15px, muted), e.g. Search. */
  icon?: LucideIcon;
  /** Text or a small control inside the box on the right (a unit, a show-password button). */
  suffix?: ReactNode;
}

/**
 * A 36px text input (32px with `compact`). `className` styles the visible box. A `ref` reaches
 * the `<input>` itself, so react-hook-form's `register()` can be spread onto it.
 */
export function Input({ label, hint, error, mono, compact, wrapperClassName, icon: Icon, suffix, className, id, ...props }: InputProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const invalid = Boolean(error) || props['aria-invalid'] === true || props['aria-invalid'] === 'true';
  const font = mono ? 'font-mono text-[12px] font-medium' : '';
  let control: ReactNode;
  if (Icon || suffix) {
    control = <div className={cn(
      'flex min-w-0 items-center gap-2 rounded-sm border border-hairline bg-card px-3 text-muted transition-colors duration-fast',
      'focus-within:border-hairline-strong focus-within:shadow-focus-input',
      compact ? 'h-8 max-lg:h-10' : 'h-9 max-lg:h-11',
      invalid && 'border-status-red focus-within:border-status-red',
      props.disabled && 'cursor-not-allowed bg-hover text-muted',
      className,
    )}>
      {Icon && <Icon size={15} aria-hidden="true" className="shrink-0"/>}
      <input id={inputId} aria-invalid={invalid || undefined}
        className={cn('h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-ink tabular-nums outline-none disabled:cursor-not-allowed', font)}
        {...props}/>
      {suffix && <span className="flex shrink-0 items-center text-small text-muted">{suffix}</span>}
    </div>;
  } else {
    control = <input id={inputId} aria-invalid={invalid || undefined}
      className={cn('field', compact && 'min-h-8 py-[6px] max-lg:min-h-10', font, className)} {...props}/>;
  }
  return withField(control, inputId, { label, hint, error, wrapperClassName });
}

export interface TextareaProps extends ComponentProps<'textarea'>, Omit<ControlExtras, 'compact'> {}

/** A multi-line field with the same border, focus and error treatment as Input. Resizes vertically. */
export function Textarea({ label, hint, error, mono, wrapperClassName, className, id, ...props }: TextareaProps) {
  const autoId = useId();
  const textareaId = id ?? autoId;
  const control = <textarea id={textareaId} aria-invalid={Boolean(error) || undefined}
    className={cn('field resize-y leading-relaxed', mono && 'font-mono text-[12px] font-medium', className)} {...props}/>;
  return withField(control, textareaId, { label, hint, error, wrapperClassName });
}

export type SelectOption = string | { value: string; label: string; disabled?: boolean };

export interface SelectProps extends Omit<ComponentProps<'button'>, 'onChange' | 'value' | 'defaultValue'>, Omit<ControlExtras, 'mono'> {
  value: string;
  /** Called like a native select's: `event.target.value` is the choice. */
  onChange?(event: ChangeEvent<HTMLSelectElement>): void;
  /** Options as data. `children` (`<option>` elements) still work and are listed after these. */
  options?: ReadonlyArray<SelectOption>;
  /** Shown while nothing is chosen. */
  placeholder?: string;
}

interface Choice { value: string; label: ReactNode; disabled?: boolean }

/** `<option>` children as data, through fragments and lists. */
function choicesOf(children: ReactNode): Choice[] {
  return Children.toArray(children).flatMap((child): Choice[] => {
    if (!isValidElement<ComponentProps<'option'>>(child)) return [];
    if (child.type === Fragment) return choicesOf(child.props.children);
    const text = Children.toArray(child.props.children).join('');
    return [{ value: String(child.props.value ?? text), label: text, disabled: child.props.disabled }];
  });
}

/** Radix keeps '' for "nothing chosen", and several lists here have '' as a real choice ("All"). */
const NOTHING = '__none__';

/** shadcn's Select (Radix): a 36px field that opens a list. Arrow keys, typing to find, Escape. */
export function Select({ label, hint, error, compact, wrapperClassName, options = [], placeholder, className, children, id, value, onChange, disabled, ...props }: SelectProps) {
  const autoId = useId();
  const selectId = id ?? autoId;
  const choices: Choice[] = [...options.map((option) => typeof option === 'string' ? { value: option, label: option } : option), ...choicesOf(children)];
  const known = choices.some((choice) => choice.value === value);
  const control = <RadixSelect.Root value={known ? value || NOTHING : ''} disabled={disabled}
    onValueChange={(next) => {
      const chosen = next === NOTHING ? '' : next;
      onChange?.({ target: { value: chosen }, currentTarget: { value: chosen } } as ChangeEvent<HTMLSelectElement>);
    }}>
    <RadixSelect.Trigger id={selectId} aria-invalid={Boolean(error) || undefined}
      className={cn('field flex max-w-full items-center gap-2 text-left data-[placeholder]:text-muted', compact && 'min-h-8 py-[6px] text-small max-lg:min-h-10', className)} {...props}>
      <span className="min-w-0 flex-1 truncate"><RadixSelect.Value placeholder={known ? undefined : placeholder ?? value}/></span>
      <ChevronDown size={14} aria-hidden="true" className="shrink-0 text-muted"/>
    </RadixSelect.Trigger>
    <RadixSelect.Portal>
      <RadixSelect.Content position="popper" sideOffset={4} collisionPadding={8}
        className="animate-pop z-[60] max-h-[min(320px,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] max-w-[min(420px,calc(100vw-16px))] overflow-hidden rounded-md border border-hairline bg-popover text-ink shadow-menu">
        <RadixSelect.ScrollUpButton className="grid h-6 place-items-center text-muted"><ChevronUp size={14} aria-hidden="true"/></RadixSelect.ScrollUpButton>
        <RadixSelect.Viewport className="p-1">
          {choices.map((choice) => <RadixSelect.Item key={choice.value} value={choice.value || NOTHING} disabled={choice.disabled}
            className="relative flex min-h-8 max-lg:min-h-11 cursor-default select-none items-center rounded-xs py-1 pl-2 pr-8 text-body leading-[1.4] outline-none focus-visible:shadow-none data-[disabled]:pointer-events-none data-[highlighted]:bg-tint data-[disabled]:text-muted">
            <RadixSelect.ItemText>{choice.label}</RadixSelect.ItemText>
            <RadixSelect.ItemIndicator className="absolute right-2 grid place-items-center"><Check size={14} aria-hidden="true"/></RadixSelect.ItemIndicator>
          </RadixSelect.Item>)}
        </RadixSelect.Viewport>
        <RadixSelect.ScrollDownButton className="grid h-6 place-items-center text-muted"><ChevronDown size={14} aria-hidden="true"/></RadixSelect.ScrollDownButton>
      </RadixSelect.Content>
    </RadixSelect.Portal>
  </RadixSelect.Root>;
  return withField(control, selectId, { label, hint, error, wrapperClassName });
}

export interface ToggleProps {
  checked: boolean;
  onChange(next: boolean): void;
  /** Text to the right of the switch. Without it, pass `ariaLabel`. */
  label?: ReactNode;
  /** 11px muted line under the label. */
  hint?: ReactNode;
  disabled?: boolean;
  /** Accessible name when there is no visible label (e.g. an "Active" column in a table). */
  ariaLabel?: string;
  id?: string;
  className?: string;
}

/** shadcn's Switch (Radix), 32×18, green when on. The label beside it toggles it too. */
export function Toggle({ checked, onChange, label, hint, disabled, ariaLabel, id, className }: ToggleProps) {
  return <label className={cn('flex gap-3', hint ? 'items-start' : 'items-center', disabled ? 'cursor-not-allowed' : 'cursor-pointer', className)}>
    <Switch.Root id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={ariaLabel}
      className={cn('inline-flex h-[18px] w-8 shrink-0 items-center rounded-pill p-0.5 transition-colors duration-fast focus-visible:shadow-focus focus-visible:outline-none',
        'bg-hairline-strong data-[state=checked]:bg-primary disabled:cursor-not-allowed disabled:opacity-50', hint ? 'mt-px' : '')}>
      <Switch.Thumb className="h-3.5 w-3.5 rounded-full bg-card transition-transform duration-fast data-[state=checked]:translate-x-3.5"/>
    </Switch.Root>
    {(label || hint) && <span className="min-w-0">
      {label && <span className={cn('block text-body', disabled ? 'text-muted' : 'text-ink')}>{label}</span>}
      {hint && <span className="mt-0.5 block text-small text-muted">{hint}</span>}
    </span>}
  </label>;
}

export interface SegmentedOption<T extends string> { id: T; label: ReactNode; count?: number }

/**
 * shadcn's toggle group (Radix) for a small set of views: time range, filter, layout. Tab lands on
 * the chosen one and the arrow keys move between them; pressing the chosen one again keeps it.
 */
// `NoInfer` keeps the option-id union coming from `value` alone: an inline array literal would
// otherwise widen it to `string`, and a setState handler would widen it to SetStateAction.
export function Segmented<T extends string>({ value, onChange, options, label, size = 'md', pairs = false, className }: {
  value: T; onChange(next: NoInfer<T>): void;
  options: ReadonlyArray<SegmentedOption<NoInfer<T>>>;
  /** Accessible name of the group, e.g. "Date range". */
  label: string;
  /** `md` 28px options (default) or `sm` 24px. */
  size?: 'sm' | 'md';
  /** Two by two on a phone, for four options too long for one line. */
  pairs?: boolean;
  className?: string;
}) {
  return <ToggleGroup.Root type="single" value={value} onValueChange={(next) => { if (next) onChange(next as T); }} aria-label={label}
    className={cn('inline-flex max-w-full flex-wrap items-center gap-0.5 self-start rounded-md bg-subtle p-0.5', pairs && 'max-sm:flex max-sm:[&>button]:flex-1 max-sm:[&>button]:basis-[45%]', className)}>
    {options.map((option) => <ToggleGroup.Item key={option.id} value={option.id}
      className={cn('inline-flex items-center justify-center whitespace-nowrap rounded-sm border border-transparent px-2.5 font-display text-small font-medium max-sm:px-2 leading-none text-muted transition-colors duration-fast',
        'hover:text-ink focus-visible:shadow-focus focus-visible:outline-none data-[state=on]:bg-tint-strong data-[state=on]:text-on-tint',
        size === 'sm' ? 'h-6 min-w-8 max-lg:h-8 max-lg:min-w-10' : 'h-7 min-w-9 max-lg:h-9')}>
      {option.label}
      {option.count !== undefined && <span className="ml-1.5 tabular-nums opacity-80">{option.count}</span>}
    </ToggleGroup.Item>)}
  </ToggleGroup.Root>;
}

/**
 * Underlined tabs (Radix) for switching panels inside a page. The panel is the caller's, so the tab
 * does not claim one. `badge` sits after the label (a CountBadge or StatusPill).
 */
export function Tabs<T extends string>({ value, onChange, tabs, className }: {
  value: T; onChange(next: NoInfer<T>): void;
  tabs: ReadonlyArray<{ id: NoInfer<T>; label: string; badge?: ReactNode }>;
  className?: string;
}) {
  // On a phone more than three do not fit, and a strip that slides hides the rest: they become a list to choose from.
  const many = tabs.length > 3;
  return <RadixTabs.Root value={value} onValueChange={(next) => onChange(next as T)} activationMode="manual" className={className}>
    {many && <div className="flex items-center gap-2 md:hidden">
      <Select aria-label={t('Section')} value={value} onChange={(event) => onChange(event.target.value as T)} options={tabs.map((tab) => ({ value: tab.id, label: tab.label }))}/>
      {tabs.find((tab) => tab.id === value)?.badge}
    </div>}
    <RadixTabs.List className={cn(many && 'max-md:hidden', "scrollbar flex gap-5 overflow-x-auto border-b border-hairline")}>
      {tabs.map((tab) => <RadixTabs.Trigger key={tab.id} value={tab.id} aria-controls={undefined}
        className="flex h-9 max-lg:h-11 shrink-0 items-center gap-2 border-b-2 border-transparent font-display text-body font-medium text-muted transition-colors duration-fast hover:text-ink focus-visible:text-ink focus-visible:shadow-[inset_0_-2px_0_var(--focus-ring-color)] focus-visible:outline-none data-[state=active]:border-primary data-[state=active]:text-on-tint">
        {tab.label}{tab.badge}
      </RadixTabs.Trigger>)}
    </RadixTabs.List>
  </RadixTabs.Root>;
}
