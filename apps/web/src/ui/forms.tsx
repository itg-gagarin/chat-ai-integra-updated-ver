import { useId, useRef, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../lib';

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
      'focus-within:border-advance focus-within:shadow-focus-input',
      compact ? 'h-8' : 'h-9',
      invalid && 'border-status-red focus-within:border-status-red',
      props.disabled && 'cursor-not-allowed opacity-50',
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
      className={cn('field', compact && 'min-h-8 py-[6px]', font, className)} {...props}/>;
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

export interface SelectProps extends ComponentProps<'select'>, Omit<ControlExtras, 'mono'> {
  /** Options as data. `children` (`<option>` elements) still work and are rendered after these. */
  options?: ReadonlyArray<SelectOption>;
  /** Adds a first, empty, disabled option with this text. */
  placeholder?: string;
}

/**
 * A native `<select>` styled as an INTEC field (36px, chevron, ellipsis). Native on purpose: the
 * OS draws the list, keyboard and screen readers work, and the list is never clipped by a card.
 * `max-w-full` keeps a long option label inside its column instead of forcing a table to scroll.
 */
export function Select({ label, hint, error, compact, wrapperClassName, options, placeholder, className, children, id, ...props }: SelectProps) {
  const autoId = useId();
  const selectId = id ?? autoId;
  const control = <select id={selectId} aria-invalid={Boolean(error) || undefined}
    className={cn('field max-w-full truncate', compact && 'min-h-8 py-[6px] text-small', className)} {...props}>
    {placeholder !== undefined && <option value="" disabled>{placeholder}</option>}
    {options?.map((option) => typeof option === 'string'
      ? <option key={option} value={option}>{option}</option>
      : <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
    {children}
  </select>;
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

/** A 36×20 switch, green when on. A real checkbox underneath (`role="switch"`), so Space toggles it. */
export function Toggle({ checked, onChange, label, hint, disabled, ariaLabel, id, className }: ToggleProps) {
  return <label className={cn('flex gap-3', hint ? 'items-start' : 'items-center', disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer', className)}>
    <input id={id} type="checkbox" role="switch" className="peer sr-only" checked={checked} disabled={disabled}
      aria-label={ariaLabel} onChange={(event) => onChange(event.target.checked)}/>
    <span aria-hidden="true" className={cn(
      'relative h-5 w-9 shrink-0 rounded-pill transition-colors duration-fast ease-standard peer-focus-visible:shadow-focus',
      checked ? 'bg-advance' : 'bg-hairline-strong',
    )}>
      <span className={cn('absolute top-0.5 h-4 w-4 rounded-full bg-[var(--white)] shadow-[0_1px_2px_rgb(0_0_0/.2)] transition-[left] duration-fast ease-standard',
        checked ? 'left-[18px]' : 'left-0.5')}/>
    </span>
    {(label || hint) && <span className="min-w-0">
      {label && <span className="block text-body text-ink">{label}</span>}
      {hint && <span className="mt-0.5 block text-caption text-muted">{hint}</span>}
    </span>}
  </label>;
}

export interface SegmentedOption<T extends string> { id: T; label: ReactNode; count?: number }

/**
 * A small set of mutually exclusive views (time range, filter, layout). A radio group: Tab lands on
 * the selected option and the arrow keys move between options. Selected = subtle fill, 600 weight.
 */
// `NoInfer` keeps the option-id union coming from `value` alone: an inline array literal would
// otherwise widen it to `string`, and a setState handler would widen it to SetStateAction.
export function Segmented<T extends string>({ value, onChange, options, label, size = 'md', className }: {
  value: T; onChange(next: NoInfer<T>): void;
  options: ReadonlyArray<SegmentedOption<NoInfer<T>>>;
  /** Accessible name of the group, e.g. "Date range". */
  label: string;
  /** `md` 28px options (default) or `sm` 24px. */
  size?: 'sm' | 'md';
  className?: string;
}) {
  const group = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent, index: number) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + options.length) % options.length;
    onChange(options[next].id);
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  };
  return <div ref={group} role="radiogroup" aria-label={label}
    className={cn('inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-sm border border-hairline bg-card p-0.5', className)}>
    {options.map((option, index) => {
      const on = value === option.id;
      return <button key={option.id} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1}
        onClick={() => onChange(option.id)} onKeyDown={(event) => move(event, index)}
        className={cn('inline-flex items-center justify-center whitespace-nowrap rounded-xs px-2 text-small leading-none transition-colors duration-fast ease-standard',
          size === 'sm' ? 'h-6 min-w-8' : 'h-7 min-w-9',
          on ? 'bg-subtle font-semibold text-ink' : 'font-medium text-muted hover:text-ink')}>
        {option.label}
        {option.count !== undefined && <span className="ml-1.5 tabular-nums opacity-70">{option.count}</span>}
      </button>;
    })}
  </div>;
}

/**
 * Underlined tabs for switching panels inside a page. The active tab is ink with a 2px ink rule;
 * the others are muted. `badge` sits after the label (a CountBadge or StatusPill).
 */
export function Tabs<T extends string>({ value, onChange, tabs, className }: {
  value: T; onChange(next: NoInfer<T>): void;
  tabs: ReadonlyArray<{ id: NoInfer<T>; label: string; badge?: ReactNode }>;
  className?: string;
}) {
  return <div role="tablist" className={cn('scrollbar flex gap-1 overflow-x-auto border-b border-hairline', className)}>
    {tabs.map((tab) => <button key={tab.id} type="button" role="tab" aria-selected={value === tab.id} onClick={() => onChange(tab.id)}
      className={cn('-mb-px flex h-9 shrink-0 items-center gap-2 border-b-2 px-3 text-body transition-colors duration-fast',
        value === tab.id ? 'border-ink font-semibold text-ink' : 'border-transparent font-medium text-muted hover:text-ink')}>
      {tab.label}{tab.badge}
    </button>)}
  </div>;
}
