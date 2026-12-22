import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Forward, UserPen, type LucideIcon } from 'lucide-react';
import { formatDateTime } from '../../components';
import { cn } from '../../lib';
import { contactInitials, type ManualLabel } from '../conversation-thread';
import { correctionLink } from '../label-corrections';
import { aiSaid, correctionStatusLabel, examplesUsedLabel, labelledBy } from './manual-label';

/** The round initials avatar of the inbox (32px in lists and the thread header, 28px in the table). */
export function Avatar({ name, size = 32 }: { name: string | null | undefined; size?: 28 | 32 }) {
  return <span aria-hidden="true" style={{ width: size, height: size }}
    className="grid shrink-0 place-items-center rounded-full bg-subtle text-[11px] font-semibold leading-none text-muted">
    {contactInitials(name)}
  </span>;
}

/** One block of the context panel: muted 16px icon, 13px / 600 title, content 10px below. */
export function PanelSection({ icon: Icon, title, caption, children }: { icon: LucideIcon; title: string; caption?: ReactNode; children: ReactNode }) {
  return <section className="flex flex-col gap-2.5 border-b border-hairline p-4 last:border-b-0">
    <div>
      <h3 className="m-0 flex items-center gap-2 text-body font-semibold text-ink">
        <Icon size={16} aria-hidden="true" className="shrink-0 text-muted"/>{title}
      </h3>
      {caption && <div className="mt-1 text-caption text-muted">{caption}</div>}
    </div>
    {children}
  </section>;
}

/** A label / value grid (96px labels), as in the mockup's context panel. */
export function Facts({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cn('m-0 grid grid-cols-[96px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-small', className)}>{children}</dl>;
}

export function Fact({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return <>
    <dt className="text-muted">{label}</dt>
    <dd className="m-0 min-w-0 break-words text-ink" title={title}>{children}</dd>
  </>;
}

/**
 * "Clarified: OTHERS → SUPPLIER" on the customer message that said what an OTHERS conversation was
 * about (2026-10-30). Sits in the message's category line, caption-sized and muted like the other
 * notes there; the category codes are server data and shown as they are.
 */
export function ClarifiedMarker({ from, to }: { from: string; to: string }) {
  return <span className="inline-flex items-center gap-1"
    title={`This message said what the conversation was about. It was ${from} until then and is ${to} now, in the same conversation.`}>
    Clarified: {from}<ArrowRight size={12} aria-hidden="true" className="shrink-0"/><span className="sr-only">to</span>{to}
  </span>;
}

/**
 * "Forwarded after 2 unanswered clarification questions" on the customer message whose turn handed
 * an unclear conversation to the General PIC (2026-10-30). Same place and weight as ClarifiedMarker.
 */
export function EscalatedMarker({ label }: { label: string }) {
  return <span className="inline-flex items-center gap-1"
    title="Nobody could tell what this customer needed after the questions the assistant asked, so the conversation went to the General PIC with the earlier messages.">
    <Forward size={12} aria-hidden="true" className="shrink-0"/>{label}
  </span>;
}

/**
 * "Labelled by Sari · AI said OTHERS / unclear" on a customer message a super admin relabelled
 * (2026-11-04). Same place and weight as ClarifiedMarker; every role sees it.
 */
export function ManualLabelMarker({ manual }: { manual: ManualLabel }) {
  return <span className="inline-flex items-center gap-1"
    title={`Corrected by hand on ${formatDateTime(manual.labelled_at)}. ${correctionStatusLabel(manual.status)}. The label is all that changed: nothing was sent or forwarded again.`}>
    <UserPen size={12} aria-hidden="true" className="shrink-0"/>{labelledBy(manual)} · {aiSaid(manual)}
  </span>;
}

/**
 * "Used 2 labelled examples · a1b2c3d4 0.91 · …": the approved corrections the classifier was shown
 * for a message (2026-11-04). The thread, the Playground simulation and the draft simulator show
 * the same line. A super admin can open each one on the Label corrections page.
 */
export function LabelledExamplesUsed({ examples, linked }: { examples: Array<{ id: string; similarity: number }>; linked: boolean }) {
  return <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
    <span>{examplesUsedLabel(examples.length)}</span>
    {examples.map((example) => {
      const label = `${example.id.slice(0, 8)} ${example.similarity.toFixed(2)}`;
      return <span key={example.id} className="text-muted" title={`Correction ${example.id}, similarity ${example.similarity.toFixed(3)}`}>
        · {linked
          ? <Link to={correctionLink(example.id)} className="rounded-xs font-mono text-[12px] font-medium text-ink hover:underline focus-visible:shadow-focus focus-visible:outline-none">{label}</Link>
          : <span className="font-mono text-[12px]">{label}</span>}
      </span>;
    })}
  </span>;
}

/**
 * Something the system did, as a thin line across the thread: a forward, a failed reply, a system
 * message, the start of a conversation. Between two hairlines, so it never reads as a message.
 */
export function ThreadDivider({ children, title }: { children: ReactNode; title?: string }) {
  return <div title={title} className="flex w-full items-center gap-2 text-caption text-muted tabular-nums">
    <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-hairline"/>
    <span className="flex min-w-0 flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-center">{children}</span>
    <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-hairline"/>
  </div>;
}
