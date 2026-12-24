import type { ComponentProps, ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { LoaderCircle, type LucideIcon } from 'lucide-react';
import { cn } from '../lib';
import { Tooltip } from './tooltip';

/**
 * - `advance` and `commit` — the filled green button. One look
 *   for "do it"; `advance` marks the screen's next step and `commit` a save, for the reader of the code.
 * - `secondary` — pastel brown. `outline` — a hairline. `ghost` — no fill until hover.
 * - `destructive` — red, for delete/close actions.
 * - `primary` and `danger` are the old names and render as `commit` and `destructive`.
 */
export type ButtonVariant = 'advance' | 'commit' | 'secondary' | 'outline' | 'ghost' | 'destructive' | 'primary' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANT: Record<ButtonVariant, string> = {
  advance: 'bg-primary text-primary-ink hover:bg-primary-hover',
  commit: 'bg-primary text-primary-ink hover:bg-primary-hover',
  primary: 'bg-primary text-primary-ink hover:bg-primary-hover',
  secondary: 'bg-brown text-on-brown hover:bg-brown-strong',
  outline: 'border-hairline bg-card text-ink hover:bg-hover',
  ghost: 'bg-transparent text-ink hover:bg-subtle',
  destructive: 'bg-status-red text-[var(--on-color-red)] hover:bg-[color-mix(in_oklch,var(--status-red)_86%,black)]',
  danger: 'bg-status-red text-[var(--on-color-red)] hover:bg-[color-mix(in_oklch,var(--status-red)_86%,black)]',
};

/**
 * The global `a:hover` rule (link colour + underline) outranks a plain text-colour utility, so a
 * button rendered as a link restates its text colour for hover and drops the underline.
 */
const LINK_HOVER: Record<ButtonVariant, string> = {
  advance: 'hover:text-primary-ink',
  commit: 'hover:text-primary-ink',
  primary: 'hover:text-primary-ink',
  secondary: 'hover:text-on-brown',
  outline: 'hover:text-ink',
  ghost: 'hover:text-ink',
  destructive: 'hover:text-[var(--on-color-red)]',
  danger: 'hover:text-[var(--on-color-red)]',
};

const SIZE: Record<ButtonSize, string> = {
  sm: 'h-7 gap-1.5 px-2 text-small max-lg:h-9 max-lg:px-3',
  md: 'h-8 gap-2 px-3 text-body max-lg:h-10 max-lg:px-4',
  lg: 'h-9 gap-2 px-3 text-body max-lg:h-11',
};

interface ButtonLookProps {
  /** Defaults to `commit` so old `<Button>` calls keep a filled look. Always pass it in new code. */
  variant?: ButtonVariant;
  /** `sm` 28px / 12px text, `md` 32px / 13px (default), `lg` 36px; 36, 40 and 44px on a phone. */
  size?: ButtonSize;
  /** Lucide icon before the label (15px, 14px at `sm`). */
  icon?: LucideIcon;
  /** Lucide icon after the label. */
  iconRight?: LucideIcon;
  /** Stretches to the container width. */
  fullWidth?: boolean;
  children?: ReactNode;
}

function buttonClass(variant: ButtonVariant, size: ButtonSize, fullWidth: boolean | undefined, className: string | undefined) {
  return cn(
    'inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-sm border border-transparent font-display font-semibold leading-none',
    'transition-colors duration-fast ease-standard focus-visible:shadow-focus focus-visible:outline-none',
    // Plain, not faded: a button that cannot be pressed yet has a readable label all the same.
    'disabled:pointer-events-none disabled:border-transparent disabled:bg-subtle disabled:text-muted',
    SIZE[size], VARIANT[variant], variant === 'ghost' && 'disabled:bg-transparent', fullWidth && 'flex w-full', className,
  );
}

export interface ButtonProps extends ComponentProps<'button'>, ButtonLookProps {
  /**
   * Work in progress (a refetch, a save): the leading `icon` spins — a spinner is shown when there
   * is none — and the button reports `aria-busy`. It does not disable the button; pass `disabled`
   * as well when a second click must be blocked.
   */
  loading?: boolean;
}

/** shadcn's button: 6px radius, 500 weight, grey when disabled. */
export function Button({ variant = 'commit', size = 'md', icon, iconRight: IconRight, fullWidth, loading, className, type = 'button', children, ...props }: ButtonProps) {
  const iconSize = size === 'sm' ? 14 : 15;
  const Icon = icon ?? (loading ? LoaderCircle : undefined);
  return <button type={type} aria-busy={loading || undefined} className={buttonClass(variant, size, fullWidth, className)} {...props}>
    {Icon && <Icon size={iconSize} aria-hidden="true" className={cn('shrink-0', loading && 'animate-spin')}/>}
    {children}
    {IconRight && <IconRight size={iconSize} aria-hidden="true" className="shrink-0"/>}
  </button>;
}

export interface ButtonLinkProps extends LinkProps, ButtonLookProps {}

/**
 * A react-router `Link` that looks exactly like `Button` (same variants and sizes): "See all",
 * "Back to conversations". Navigation stays a link, so it opens in a new tab and reads as a link
 * to screen readers. Usually `variant="ghost" size="sm" iconRight={ArrowRight}` in a card header.
 */
export function ButtonLink({ variant = 'commit', size = 'md', icon: Icon, iconRight: IconRight, fullWidth, className, children, ...props }: ButtonLinkProps) {
  const iconSize = size === 'sm' ? 14 : 15;
  return <Link className={buttonClass(variant, size, fullWidth, cn('hover:no-underline', LINK_HOVER[variant], className))} {...props}>
    {Icon && <Icon size={iconSize} aria-hidden="true" className="shrink-0"/>}
    {children}
    {IconRight && <IconRight size={iconSize} aria-hidden="true" className="shrink-0"/>}
  </Link>;
}

export interface IconButtonProps extends Omit<ComponentProps<'button'>, 'children'> {
  icon: LucideIcon;
  /** Required: becomes the accessible name and the tooltip. */
  label: string;
  /** `outline` (hairline, default) or `ghost`. */
  variant?: 'outline' | 'ghost';
  /** Square size in px. 32 (default) or 28 in dense rows; the glyph is size / 2.1. */
  size?: number;
  /** Spins the glyph and sets `aria-busy` (a refresh in flight). Does not disable the button. */
  loading?: boolean;
}

/** A square icon-only button. The glyph is muted slate and turns ink on hover. */
export function IconButton({ icon: Icon, label, variant = 'outline', size = 32, loading, className, style, type = 'button', ...props }: IconButtonProps) {
  return <Tooltip content={label}><button
    type={type}
    aria-label={label}
    aria-busy={loading || undefined}
    className={cn(
      'inline-grid shrink-0 place-items-center rounded-sm border p-0 text-muted transition-colors duration-fast ease-standard hover:text-ink',
      'focus-visible:shadow-focus focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40',
      size >= 28 && 'max-lg:min-h-10 max-lg:min-w-10',
      variant === 'ghost' ? 'border-transparent bg-transparent hover:bg-subtle' : 'border-hairline bg-card hover:bg-hover',
      className,
    )}
    style={{ width: size, height: size, ...style }}
    {...props}
  >
    <Icon size={Math.round(size / 2.1)} aria-hidden="true" className={loading ? 'animate-spin' : undefined}/>
  </button></Tooltip>;
}
