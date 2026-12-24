import type { ReactNode } from 'react';
import { Check, CheckCheck, Clock3, type LucideIcon } from 'lucide-react';
import { cn } from '../../lib';
import { t } from '../../i18n/t.ts';

/** Who a bubble belongs to: the customer on the left, the assistant (green) and colleagues (brown) on the right. */
export type BubbleTone = 'customer' | 'assistant' | 'agent';

const SURFACE: Record<BubbleTone, string> = {
  customer: 'rounded-bl-xs border-hairline bg-card',
  assistant: 'rounded-br-xs border-transparent bg-tint-strong',
  agent: 'rounded-br-xs border-transparent bg-brown-strong',
};

/**
 * One chat message. The sender's name stands above the first message of a run only; the time and,
 * on our side, what became of the message sit inside the bubble, as in WhatsApp. Anything that needs
 * attention (`footer`) goes under it. The inbox and the Playground draw the same bubble.
 */
export function Bubble({ tone, name, time, timeTitle, status, statusTitle, failed = false, footer, aside, children }: {
  tone: BubbleTone;
  /** Leave out on the messages that follow the first of a run. */
  name?: ReactNode;
  time: ReactNode;
  /** The full date and time. */
  timeTitle?: string;
  /** "Delivered", "Read", "Sending…": our own messages only. */
  status?: ReactNode;
  statusTitle?: string;
  failed?: boolean;
  footer?: ReactNode;
  /** A small control beside the bubble: what is known about the message. */
  aside?: ReactNode;
  children: ReactNode;
}) {
  const ours = tone !== 'customer';
  return <div className={cn('flex max-w-[88%] flex-col gap-1.5 sm:max-w-[min(78%,560px)]', ours ? 'items-end self-end' : 'items-start self-start')}>
    {name && <div className="px-1 text-small font-medium text-muted">{name}</div>}
    <div className="flex max-w-full items-center gap-1">
    <div className={cn('max-w-full rounded-xl border px-3.5 py-2', SURFACE[tone], failed && 'border-status-red/40 bg-card')}>
      {/* The time stands beside a short text and under a longer one, as on WhatsApp. */}
      <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
      <div className="min-w-0 max-w-full grow">{children}</div>
      <div className="ml-auto flex items-center justify-end gap-1 text-caption text-muted tabular-nums" aria-live={ours ? 'polite' : undefined}>
        <span title={timeTitle}>{time}</span>
        {status && <span title={statusTitle} className={cn('inline-flex items-center', failed && 'font-medium text-status-red')}>{status}</span>}
      </div>
      </div>
    </div>
    {aside}
    </div>
    {footer}
  </div>;
}

export function BubbleText({ children }: { children: string }) {
  return <p className="m-0 whitespace-pre-wrap break-words text-body leading-[1.6] text-ink">{children}</p>;
}

/**
 * What happened to a message: its category, who it went to, what went wrong. Indented under the
 * message behind one line, so it reads as belonging to it and never as something that was said.
 */
export function MessageNotes({ children }: { children: ReactNode }) {
  return <div className="ml-1 flex min-w-0 flex-col gap-2 self-stretch border-l-2 border-hairline py-0.5 pl-3.5">{children}</div>;
}

/** What became of our message, as WhatsApp marks it: one tick sent, two delivered, two coloured read. Anything else in words. */
export function Ticks({ status, label }: { status: string | null | undefined; label: string }) {
  const Icon = status === 'SENDING' ? Clock3 : status === 'SENT' ? Check : status === 'DELIVERED' || status === 'READ' ? CheckCheck : null;
  if (!Icon) return <>{label}</>;
  return <><Icon size={14} aria-hidden="true" className={status === 'READ' ? 'text-commit' : undefined}/><span className="sr-only">{label}</span></>;
}

/** One thing that happened, in a sentence: "Forwarded to Dewi · 09:42". Red only when somebody must act. */
export function Note({ icon: Icon, tone = 'muted', title, children }: {
  icon: LucideIcon; tone?: 'muted' | 'red'; title?: string; children: ReactNode;
}) {
  return <div title={title} className={cn('flex items-start gap-2 text-small tabular-nums', tone === 'red' ? 'text-status-red' : 'text-muted')}>
    <Icon size={14} aria-hidden="true" className="mt-0.5 shrink-0"/>
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 break-words">{children}</div>
  </div>;
}

/** The line between two days. */
export function DayDivider({ children }: { children: ReactNode }) {
  return <div className="flex justify-center py-1">
    <span className="rounded-pill border border-hairline bg-card px-3 py-1 text-caption font-medium text-muted tabular-nums">{children}</span>
  </div>;
}

/** Who has the conversation now, on one line above the reply box. */
export function SessionNote({ icon: Icon, title, body, className }: { icon: LucideIcon; title: ReactNode; body?: ReactNode; className?: string }) {
  return <div role="note" aria-label={t('Session status')} className={cn('flex flex-none items-center gap-2.5', className)}>
    <Icon size={15} aria-hidden="true" className="shrink-0 text-muted"/>
    <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-small">
      <span className="font-medium text-ink">{title}</span>
      {body && <span className="text-muted">{body}</span>}
    </div>
  </div>;
}
