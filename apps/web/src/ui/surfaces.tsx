import { useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronRight, Info, Lock, X, type LucideIcon } from 'lucide-react';
import { cn } from '../lib';
import { Button, IconButton } from './button';
import { toneStyle } from './status';
import { t } from '../i18n/t.ts';

/** Accent colours for the 3px card spine and the stat-tile rule. */
export type Accent = 'advance' | 'commit' | 'sales' | 'amber' | 'emerald' | 'red' | 'none';
const ACCENT: Record<Accent, string> = {
  advance: 'var(--brand-advance)', commit: 'var(--brand-commit)', sales: 'var(--brand-sales)',
  amber: 'var(--status-amber)', emerald: 'var(--status-emerald)', red: 'var(--status-red)', none: 'var(--border-strong)',
};

// --- Card --------------------------------------------------------------------------------

export interface CardProps extends Omit<ComponentProps<'section'>, 'title'> {
  /** 14px / 600 heading. */
  title?: ReactNode;
  /** 12px muted line under the title. */
  subtitle?: ReactNode;
  /** Muted 16px Lucide icon before the title. */
  icon?: LucideIcon;
  /** Right side of the header: a compact search, a ghost "See all", a Segmented, a Toggle. */
  actions?: ReactNode;
  /** Bottom bar with a hairline, right-aligned (buttons). */
  footer?: ReactNode;
  /**
   * Body padding. Default 20px whenever the card has a header or footer; pass `0` for a card that
   * holds a full-width table or list. A card with none of title/actions/footer/padding is a plain
   * sheet with no padding at all (the old `<Card className="p-5">` usage keeps working).
   */
  padding?: number | string;
  /** 3px ownership spine along the top edge. Use sparingly. */
  spine?: Exclude<Accent, 'none'>;
  bodyClassName?: string;
}

/**
 * A white sheet on the page ground: 1px hairline, 12px radius, no shadow, `overflow-hidden` (pass
 * `overflow-visible` in className when a popover must escape it).
 */
export function Card({ title, subtitle, icon: Icon, actions, footer, padding, spine, bodyClassName, className, style, children, ...rest }: CardProps) {
  const spineStyle: CSSProperties | undefined = spine ? { borderTop: `var(--spine-width) solid ${ACCENT[spine]}` } : undefined;
  const structured = title !== undefined || subtitle !== undefined || actions !== undefined || footer !== undefined || padding !== undefined || Icon !== undefined;
  if (!structured) {
    return <section className={cn('min-w-0 rounded-lg border border-hairline bg-card', className)} style={{ ...spineStyle, ...style }} {...rest}>{children}</section>;
  }
  const bodyPadding = padding === undefined ? 20 : padding;
  return <section className={cn('flex min-w-0 flex-col overflow-hidden rounded-lg border border-hairline bg-card', className)} style={{ ...spineStyle, ...style }} {...rest}>
    {(title !== undefined || actions !== undefined || Icon) && <header className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2 px-5 pt-4 sm:flex-nowrap">
      {Icon && <Icon size={16} aria-hidden="true" className="shrink-0 text-muted"/>}
      <div className="min-w-[45%] flex-1 sm:min-w-0">
        {title !== undefined && <h3 className="m-0 text-h4 text-ink">{title}</h3>}
        {subtitle !== undefined && <div className="text-small text-muted">{subtitle}</div>}
      </div>
      {actions !== undefined && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>}
    <div className={cn('min-w-0 flex-1', bodyClassName)} style={{ padding: bodyPadding }}>{children}</div>
    {footer !== undefined && <footer className="flex flex-wrap justify-end gap-2 border-t border-hairline px-5 py-4">{footer}</footer>}
  </section>;
}

// --- StatTile ----------------------------------------------------------------------------

export type DeltaTone = 'emerald' | 'red' | 'amber' | 'neutral';

export interface StatTileProps {
  /** 12px muted label, led by a 3×12px accent rule. */
  label: ReactNode;
  /** 24px / 600 ink, tabular figures. */
  value: ReactNode;
  /** Small muted unit after the value ("%", "s"). */
  unit?: ReactNode;
  /** Soft pill after the value ("+12% vs yesterday"). Colour follows the sign unless `deltaTone` is set. */
  delta?: string | number;
  deltaTone?: DeltaTone;
  /** Muted 11px note. Joined into the delta pill when there is a delta, as in the design system. */
  caption?: ReactNode;
  /** Colour of the rule before the label. Default `advance`. */
  accent?: Accent;
  /** Old prop: same as `caption`. */
  hint?: ReactNode;
  /** Old prop: `success`/`warning`/`critical`/`neutral`, mapped to an accent when `accent` is not set. */
  tone?: 'neutral' | 'success' | 'warning' | 'critical';
  children?: ReactNode;
  className?: string;
}

const TONE_ACCENT: Record<NonNullable<StatTileProps['tone']>, Accent> = { neutral: 'none', success: 'emerald', warning: 'amber', critical: 'red' };

/** One number with its meaning. Colour is always paired with a word, never on its own. */
export function StatTile({ label, value, unit, delta, deltaTone, caption, accent, hint, tone, children, className }: StatTileProps) {
  const note = caption ?? hint;
  const rule = accent ?? (tone ? TONE_ACCENT[tone] : 'advance');
  const up = typeof delta === 'string' ? !delta.trim().startsWith('-') : (delta ?? 0) >= 0;
  const dTone = deltaTone ?? (up ? 'emerald' : 'red');
  return <div className={cn('flex min-w-0 flex-col gap-2 rounded-lg border border-hairline bg-card p-5', className)}>
    <div className="flex items-center gap-2 text-label text-muted">
      <span aria-hidden="true" className="h-3 w-[3px] shrink-0 rounded-[2px]" style={{ background: ACCENT[rule] }}/>
      {label}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <span className="inline-flex items-baseline gap-1">
        <span className="text-stat text-ink tabular-nums">{value}</span>
        {unit !== undefined && <span className="text-[12px] font-medium leading-none text-muted">{unit}</span>}
      </span>
      {delta !== undefined && <span className="inline-flex h-[18px] items-center whitespace-nowrap rounded-pill px-1.5 text-[11px] font-medium leading-none tabular-nums"
        style={toneStyle(dTone)}>
        {delta}{note ? <>&nbsp;{note}</> : null}
      </span>}
      {delta === undefined && note !== undefined && <span className="text-caption leading-[1.4] text-muted">{note}</span>}
    </div>
    {children}
  </div>;
}

// --- Dialog ------------------------------------------------------------------------------

export interface DialogProps {
  /** Default true, so `{open && <Dialog …/>}` works as well as `<Dialog open={open} …/>`. */
  open?: boolean;
  /** 16px / 600 heading; also the accessible name. */
  title: ReactNode;
  /** 13px muted line under the title. */
  description?: ReactNode;
  /** Escape, the close button and a click on the scrim call this — never while `busy`. */
  onClose(): void;
  /** Right-aligned button row with a hairline above. */
  footer?: ReactNode;
  /** Max width in px. Default 480. */
  width?: number;
  /** A save in flight: the dialog cannot be dismissed, so it is never abandoned halfway. */
  busy?: boolean;
  /** `alertdialog` for confirmations; focus then lands on the panel, not on a button. */
  role?: 'dialog' | 'alertdialog';
  /** Hide the × button (confirmations, which have a Cancel button). */
  hideClose?: boolean;
  children?: ReactNode;
}

/**
 * A modal over the page: `--overlay` scrim, white panel, 12px radius, floating shadow.
 *
 * Rendered into <body>, not where it was written. A `position: fixed` element is positioned
 * against the viewport only while no ancestor carries a filter, a transform or a backdrop-filter;
 * a portal puts the overlay beyond every such ancestor wherever the dialog is used from (the rule
 * editor's sticky draft bar was one). Focus moves into the dialog on open — the first field, or
 * the panel itself — and returns to whatever had it on close.
 */
export function Dialog({ open = true, title, description, onClose, footer, width = 480, busy, role = 'dialog', hideClose, children }: DialogProps) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const field = role === 'dialog'
      ? panel.current?.querySelector<HTMLElement>('input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])')
      : null;
    (field ?? panel.current)?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busyRef.current) closeRef.current(); };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
    };
  }, [open, role]);

  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-[var(--overlay)] p-4 sm:p-8"
      onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div ref={panel} tabIndex={-1} role={role} aria-modal="true" aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined}
        className="flex w-full flex-col rounded-lg border border-hairline bg-card text-ink shadow-floating focus-visible:outline-none focus-visible:shadow-floating"
        style={{ maxWidth: width }}>
        <div className="flex items-start gap-3 px-5 pt-5">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="m-0 text-h3 text-ink">{title}</h2>
            {description && <p id={descriptionId} className="mb-0 mt-1 text-body text-muted">{description}</p>}
          </div>
          {!hideClose && <IconButton icon={X} label={t('Close')} variant="ghost" onClick={onClose} disabled={busy} className="-mr-1.5 -mt-1"/>}
        </div>
        <div className="p-5">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-hairline px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/**
 * The old form/detail modal, now a Dialog: `md` is 520px, `lg` 672px. Prefer `Dialog` in new code.
 */
export function Modal({ title, description, children, footer, busy, onClose, size = 'md' }: {
  title: string; description?: ReactNode; children: ReactNode; footer?: ReactNode;
  busy?: boolean; onClose(): void; size?: 'md' | 'lg';
}) {
  return <Dialog title={title} description={description} footer={footer} busy={busy} onClose={onClose} width={size === 'lg' ? 672 : 520}>{children}</Dialog>;
}

/**
 * A confirmation the user must answer deliberately. Escape cancels, focus lands on the dialog (not
 * on the confirm button), and the destructive choice is never the one that happens by accident.
 * `tone`: `danger` (default, red) or `primary` (indigo commit).
 */
export function ConfirmDialog({ title, body, confirmLabel, cancelLabel = t('Cancel'), tone = 'danger', busy, onConfirm, onCancel }: {
  title: string; body: ReactNode; confirmLabel: string; cancelLabel?: string;
  tone?: 'danger' | 'primary'; busy?: boolean; onConfirm(): void; onCancel(): void;
}) {
  return <Dialog role="alertdialog" hideClose title={title} onClose={onCancel} busy={busy} width={440}
    footer={<>
      <Button variant="outline" onClick={onCancel} disabled={busy}>{cancelLabel}</Button>
      <Button variant={tone === 'danger' ? 'destructive' : 'commit'} onClick={onConfirm} disabled={busy}>
        {busy ? t('Working…') : confirmLabel}
      </Button>
    </>}>
    <div className="text-body text-muted">{body}</div>
  </Dialog>;
}

// --- Tooltip -----------------------------------------------------------------------------

/** An ink tooltip on hover and keyboard focus. For icon buttons, `IconButton`'s `label` is usually enough. */
export function Tooltip({ content, placement = 'top', children, className }: {
  content: ReactNode; placement?: 'top' | 'bottom'; children: ReactNode; className?: string;
}) {
  const [show, setShow] = useState(false);
  const id = useId();
  return <span className={cn('relative inline-flex', className)} aria-describedby={show ? id : undefined}
    onMouseEnter={() => setShow(true)} onMouseLeave={() => setShow(false)} onFocus={() => setShow(true)} onBlur={() => setShow(false)}>
    {children}
    {show && <span id={id} role="tooltip"
      className={cn('pointer-events-none absolute left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-sm bg-ink px-2 py-1 text-[12px] font-medium leading-[1.5] text-on-ink shadow-floating',
        placement === 'bottom' ? 'top-[calc(100%+6px)]' : 'bottom-[calc(100%+6px)]')}>
      {content}
    </span>}
  </span>;
}

// --- Empty, Alert, Locked, Collapsible --------------------------------------------------

/**
 * An empty state that says what the screen is for, not "No data": "No documents yet. Upload a
 * price list or FAQ so the assistant can answer from it."
 */
export function Empty({ title, body, icon: Icon, action, className }: {
  title: ReactNode; body?: ReactNode; icon?: LucideIcon; action?: ReactNode; className?: string;
}) {
  return <div className={cn('flex min-h-44 flex-col items-center justify-center px-4 py-8 text-center', className)}>
    {Icon && <div className="mb-3 grid h-9 w-9 place-items-center rounded-md bg-subtle text-muted"><Icon size={17} aria-hidden="true"/></div>}
    <div className="text-h4 text-ink">{title}</div>
    {body && <div className="mt-1 max-w-md text-body text-muted">{body}</div>}
    {action && <div className="mt-4">{action}</div>}
  </div>;
}

const ALERT_TONE = {
  info: { pill: 'commit', icon: Info },
  success: { pill: 'emerald', icon: CheckCircle2 },
  warning: { pill: 'amber', icon: AlertTriangle },
  critical: { pill: 'red', icon: AlertCircle },
} as const;

/** An inline notice inside a page or card: soft tint, state icon, 13px title, optional body. */
export function Alert({ tone, title, children, action, className }: {
  tone: 'info' | 'warning' | 'critical' | 'success'; title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string;
}) {
  const { pill, icon: Icon } = ALERT_TONE[tone];
  const { background, color } = toneStyle(pill);
  return <div role={tone === 'critical' ? 'alert' : undefined} className={cn('flex items-start gap-2.5 rounded-md px-4 py-3 text-body', className)} style={{ background }}>
    <Icon size={16} aria-hidden="true" className="mt-px shrink-0" style={{ color }}/>
    <div className="min-w-0 flex-1">
      <div className="font-semibold text-ink">{title}</div>
      {children && <div className="mt-0.5 text-body text-muted">{children}</div>}
    </div>
    {action && <div className="shrink-0">{action}</div>}
  </div>;
}

/** Marks a rule the server enforces and the form cannot change, so it reads as design, not as a bug. */
export function Locked({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex items-start gap-1.5 rounded-md px-2.5 py-1.5 text-small leading-[1.4]', className)} style={toneStyle('amber')}>
    <Lock size={12} aria-hidden="true" className="mt-0.5 shrink-0"/>{children}
  </span>;
}

/**
 * A disclosure. A real `<button>` with `aria-expanded` and `aria-controls` rather than a clickable
 * div, so it is reachable and announced correctly; the chevron rotates but never carries the state
 * on its own. `tone="locked"` gives the amber tint used for server-enforced rules.
 */
export function Collapsible({ title, summary, children, defaultOpen = false, id, tone = 'default', className }: {
  title: ReactNode; summary?: ReactNode; children: ReactNode; defaultOpen?: boolean; id: string;
  tone?: 'default' | 'locked'; className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const locked = tone === 'locked';
  return <div className={cn('overflow-hidden rounded-md border', locked ? 'border-status-amber/30' : 'border-hairline', className)}
    style={locked ? { background: 'color-mix(in oklch, var(--status-amber) 6%, var(--surface-card))' } : undefined}>
    <button type="button" aria-expanded={open} aria-controls={`${id}-panel`} id={`${id}-trigger`}
      onClick={() => setOpen(!open)}
      className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus focus-visible:outline-none">
      <ChevronRight size={16} aria-hidden="true" className={cn('mt-px shrink-0 transition-transform duration-fast', locked ? 'text-status-amber' : 'text-muted', open && 'rotate-90')}/>
      <span className="min-w-0 flex-1">
        <span className="block text-body font-semibold text-ink">{title}</span>
        {summary && <span className="mt-0.5 block text-small text-muted">{summary}</span>}
      </span>
      <span className="shrink-0 text-small text-muted">{open ? t('Hide') : t('Show')}</span>
    </button>
    <div id={`${id}-panel`} role="region" aria-labelledby={`${id}-trigger`} hidden={!open}
      className="border-t border-hairline p-4">{children}</div>
  </div>;
}
