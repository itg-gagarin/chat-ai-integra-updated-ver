import { useRef, type ComponentProps, type ReactNode } from 'react';
import { AlertDialog as RadixAlert, Collapsible as RadixCollapsible, Dialog as RadixDialog } from 'radix-ui';
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronRight, Info, Lock, X, type LucideIcon } from 'lucide-react';
import { cn, isTouch } from '../lib';
import { Button, IconButton } from './button';
import { softStyle, toneColor } from './status';
import { t } from '../i18n/t.ts';

// --- Card --------------------------------------------------------------------------------

export interface CardProps extends Omit<ComponentProps<'section'>, 'title'> {
  /** 14px / 600 heading. */
  title?: ReactNode;
  /** 12px muted line under the title. */
  subtitle?: ReactNode;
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
  bodyClassName?: string;
}

/**
 * A sheet: 1px hairline, 8px radius, no shadow, `overflow-hidden` (pass
 * `overflow-visible` in className when a popover must escape it).
 */
export function Card({ title, subtitle, actions, footer, padding, bodyClassName, className, children, ...rest }: CardProps) {
  const structured = title !== undefined || subtitle !== undefined || actions !== undefined || footer !== undefined || padding !== undefined;
  if (!structured) {
    return <section className={cn('min-w-0 rounded-lg border border-hairline bg-card', className)} {...rest}>{children}</section>;
  }
  const bodyPadding = padding === undefined ? 20 : padding;
  return <section className={cn('flex min-w-0 flex-col overflow-hidden rounded-lg border border-hairline bg-card', className)} {...rest}>
    {(title !== undefined || actions !== undefined) && <header className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2 px-5 pt-4 sm:flex-nowrap">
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

export interface StatTileProps {
  /** 12px muted label. */
  label: ReactNode;
  /** 24px / 600 ink, tabular figures. */
  value: ReactNode;
  /** Small muted unit after the value ("%", "s"). */
  unit?: ReactNode;
  /** Muted 12px note under the value. */
  caption?: ReactNode;
  /** A coloured dot before the label, only for a number that asks for something. */
  attention?: 'amber' | 'red';
  children?: ReactNode;
  className?: string;
}

/** One number with its meaning. Put several in a `StatRow`. */
export function StatTile({ label, value, unit, caption, attention, children, className }: StatTileProps) {
  return <div style={attention && { background: softStyle(toneColor(attention)).background }} className={cn('flex min-w-0 flex-1 basis-40 flex-col gap-1 bg-card px-4 py-3.5 sm:px-5 sm:py-4', className)}>
    <div className="flex items-center gap-1.5 text-label text-muted">
      {attention && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: toneColor(attention) }}/>}
      {label}
    </div>
    <div className="flex items-baseline gap-1">
      <span className="font-display text-stat text-ink tabular-nums">{value}</span>
      {unit !== undefined && <span className="text-body text-muted">{unit}</span>}
    </div>
    {caption !== undefined && caption !== null && <div className="text-small leading-[1.4] text-muted">{caption}</div>}
    {children}
  </div>;
}

/** The page's numbers as one sheet, divided by hairlines; the last line stretches when they wrap. */
export function StatRow({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn('flex flex-wrap gap-px overflow-hidden rounded-lg border border-hairline bg-hairline', className)}>{children}</section>;
}

/**
 * The line above a page's content, the same on every page: what limits the view on the left, how
 * fresh it is and the actions on the right.
 */
export function PageBar({ children, note, actions, className }: { children?: ReactNode; note?: ReactNode; actions?: ReactNode; className?: string }) {
  return <div className={cn('flex min-h-8 flex-wrap items-center gap-x-4 gap-y-3 max-sm:[&>p]:min-w-0 max-sm:[&>p]:flex-1 max-sm:[&>p]:basis-40', className)}>
    {children}
    {(note || actions) && <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
      {note && <span className="text-small text-muted">{note}</span>}
      {actions}
    </div>}
  </div>;
}

/** Grey bars where text or a figure is about to appear. The words are for screen readers. */
export function Skeleton({ label, lines = 3, className }: { label: string; lines?: number; className?: string }) {
  return <div role="status" className={cn('flex flex-col gap-3', className)}>
    <span className="sr-only">{label}</span>
    {Array.from({ length: lines }, (_, index) => <span key={index} aria-hidden="true" className="h-4 animate-pulse rounded-xs bg-subtle" style={{ width: `${[72, 94, 58, 86][index % 4]}%` }}/>)}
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

const SCRIM = 'animate-fade fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-[var(--overlay)] p-8 max-md:place-items-end max-md:p-0 max-md:pt-12';
const PANEL = 'animate-pop flex w-full flex-col rounded-lg border border-hairline bg-popover text-ink shadow-floating focus-visible:outline-none focus-visible:shadow-floating max-md:animate-sheet max-md:!max-w-none max-md:rounded-b-none max-md:rounded-t-xl max-md:border-x-0 max-md:border-b-0 max-md:pb-[env(safe-area-inset-bottom)]';

/**
 * shadcn's Dialog and AlertDialog (Radix): focus stays inside and goes back where it was, the page
 * behind does not scroll, Escape closes. Focus starts on the first field, or on the panel itself.
 * On a phone it is a sheet that comes up from the bottom, and no field is focused for the person: that
 * would put the keyboard over what they came to read. A confirmation (`alertdialog`) does not close on a click beside it.
 */
export function Dialog({ open = true, title, description, onClose, footer, width = 480, busy, role = 'dialog', hideClose, children }: DialogProps) {
  const Part = role === 'alertdialog' ? RadixAlert : RadixDialog;
  // Radix gives focus back to its own trigger; these dialogs are opened from state and have none.
  const opener = useRef<HTMLElement | null>(null);
  return <Part.Root open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
    <Part.Portal>
      <Part.Overlay className={SCRIM}>
        <Part.Content className={PANEL} style={{ maxWidth: width }} {...(description ? {} : { 'aria-describedby': undefined })}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            opener.current = document.activeElement as HTMLElement | null;
            const panel = event.currentTarget as HTMLElement;
            const field = role === 'dialog' && !isTouch()
              ? panel.querySelector<HTMLElement>('input:not([disabled]):not([type="hidden"]), button[role="combobox"]:not([disabled]), textarea:not([disabled])')
              : null;
            (field ?? panel).focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (opener.current?.isConnected) opener.current.focus();
          }}>
          <div className="flex items-start gap-3 px-5 pt-5">
            <div className="min-w-0 flex-1">
              <Part.Title className="m-0 text-h3 text-ink">{title}</Part.Title>
              {description && <Part.Description className="mb-0 mt-1 text-body text-muted">{description}</Part.Description>}
            </div>
            {!hideClose && <IconButton icon={X} label={t('Close')} variant="ghost" onClick={onClose} disabled={busy} className="-mr-1.5 -mt-1"/>}
          </div>
          <div className="p-5">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-hairline px-5 py-3 max-md:[&>button]:h-11 max-md:[&>button]:flex-1">{footer}</div>}
        </Part.Content>
      </Part.Overlay>
    </Part.Portal>
  </Part.Root>;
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
 * `tone`: `danger` (default, red) or `primary`.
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

// --- Empty, Alert, Locked, Collapsible --------------------------------------------------

/**
 * An empty state that says what the screen is for, not "No data": "No documents yet. Upload a
 * price list or FAQ so the assistant can answer from it."
 */
export function Empty({ title, body, icon: Icon, action, className }: {
  title: ReactNode; body?: ReactNode; icon?: LucideIcon; action?: ReactNode; className?: string;
}) {
  return <div className={cn('flex min-h-32 flex-col items-center justify-center px-4 py-8 text-center', className)}>
    {Icon && <Icon size={20} aria-hidden="true" className="mb-2 text-on-brown"/>}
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

/** shadcn's Alert in the pastel of its state: icon, 13px title, optional body. */
export function Alert({ tone, title, children, action, className }: {
  tone: 'info' | 'warning' | 'critical' | 'success'; title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string;
}) {
  const { pill, icon: Icon } = ALERT_TONE[tone];
  return <div role={tone === 'critical' ? 'alert' : undefined} style={{ ...softStyle(toneColor(pill)), color: undefined }}
    className={cn('flex items-start gap-2.5 rounded-md border px-4 py-3 text-body', className)}>
    <Icon size={16} aria-hidden="true" className="mt-px shrink-0" style={{ color: toneColor(pill) }}/>
    <div className="min-w-0 flex-1">
      <div className="font-medium text-ink">{title}</div>
      {children && <div className="mt-0.5 text-body text-ink">{children}</div>}
    </div>
    {action && <div className="shrink-0">{action}</div>}
  </div>;
}

/** Marks a rule the server enforces and the form cannot change, so it reads as design, not as a bug. */
export function Locked({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex items-start gap-1.5 text-small leading-[1.4] text-muted', className)}>
    <Lock size={12} aria-hidden="true" className="mt-0.5 shrink-0"/>{children}
  </span>;
}

/**
 * shadcn's Collapsible (Radix). The panel stays mounted while closed, so what was typed in it is kept.
 * `tone="locked"` marks rules the server enforces with a lock.
 */
export function Collapsible({ title, summary, children, defaultOpen = false, id, tone = 'default', className }: {
  title: ReactNode; summary?: ReactNode; children: ReactNode; defaultOpen?: boolean; id: string;
  tone?: 'default' | 'locked'; className?: string;
}) {
  return <RadixCollapsible.Root id={id} defaultOpen={defaultOpen} className={cn('rounded-md border border-hairline', className)}>
    <RadixCollapsible.Trigger id={`${id}-trigger`}
      className="group flex w-full items-start gap-3 rounded-md px-4 py-3 text-left transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus focus-visible:outline-none">
      <ChevronRight size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-muted transition-transform duration-fast group-data-[state=open]:rotate-90"/>
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium text-ink">{title}</span>
        {summary && <span className="mt-0.5 block text-small text-muted">{summary}</span>}
      </span>
      {tone === 'locked' && <Lock size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-muted"/>}
    </RadixCollapsible.Trigger>
    <RadixCollapsible.Content forceMount role="region" aria-labelledby={`${id}-trigger`} className="border-t border-hairline p-4 data-[state=closed]:hidden">{children}</RadixCollapsible.Content>
  </RadixCollapsible.Root>;
}
