import type { CSSProperties, ReactNode } from 'react';
import { cn } from '../lib';
import { categoryColor } from './category.ts';
import { t } from '../i18n/t.ts';

/** What a pill's colour means. `neutral` is a plain fact, such as a language. A category has its own `CategoryPill`. */
export type PillTone = 'neutral' | 'advance' | 'commit' | 'sales' | 'amber' | 'emerald' | 'red';

const PILL_COLOR: Record<PillTone, [hue: string, onHue: string]> = {
  neutral: ['var(--slate-500)', 'var(--surface-card)'],
  advance: ['var(--brand-advance)', 'var(--on-color-advance)'],
  commit: ['var(--brand-commit)', 'var(--on-color-commit)'],
  sales: ['var(--brand-sales)', 'var(--on-color-sales)'],
  amber: ['var(--status-amber)', 'var(--on-color-amber)'],
  emerald: ['var(--status-emerald)', 'var(--on-color-emerald)'],
  red: ['var(--status-red)', 'var(--on-color-red)'],
};

/** Pastel fill, line and readable words from one colour, in both themes. */
export const softStyle = (hue: string): CSSProperties => ({
  background: `color-mix(in oklch, ${hue} 18%, var(--surface-card))`,
  borderColor: `color-mix(in oklch, ${hue} 38%, var(--surface-card))`,
  color: `color-mix(in oklch, ${hue} 38%, var(--text-default))`,
});

const PILL = 'inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap border px-1.5 font-display text-[11px] font-semibold leading-none';

/** A category's label square, in the category's own pastel. No dot: a dot means a state. The words default to the code. */
export function CategoryPill({ code, children, className, title }: { code: string | null | undefined; children?: ReactNode; className?: string; title?: string }) {
  return <span title={title} style={softStyle(categoryColor(code))} className={cn(PILL, 'rounded-xs', className)}>{children ?? code}</span>;
}

/** The full hue of a tone, for an icon or a line. */
export const toneColor = (tone: PillTone) => PILL_COLOR[tone][0];

export interface StatusPillProps {
  /** Default `neutral`. */
  tone?: PillTone;
  /** Kept for a neutral pill that is a state ("Off"); every other tone has its dot anyway. */
  dot?: boolean;
  /** Full-colour fill. Rarely needed. */
  solid?: boolean;
  /** The dot and the word without the border, for a status column in a table. */
  plain?: boolean;
  children?: ReactNode;
  className?: string;
  /** Native tooltip, e.g. the reason behind a state. */
  title?: string;
}

/** shadcn's badge, 20px, round, in the pastel of its state, with a dot so the colour is not the only sign. */
export function StatusPill({ tone = 'neutral', dot, solid, plain, children, className, title }: StatusPillProps) {
  const [hue, onHue] = PILL_COLOR[tone] ?? PILL_COLOR.neutral;
  const style: CSSProperties | undefined = solid ? { background: hue, color: onHue, borderColor: hue } : plain ? undefined : tone === 'neutral' ? undefined : softStyle(hue);
  return <span title={title} style={style}
    className={cn(PILL, 'rounded-pill border-hairline bg-subtle px-2 text-ink', plain && 'border-0 bg-transparent px-0 font-sans text-[13px] font-normal', className)}>
    {(dot || tone !== 'neutral') && !solid && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: hue }}/>}
    {children}
  </span>;
}

/** Old tone names, still accepted by `Badge`. */
export type LegacyBadgeTone = 'neutral' | 'success' | 'warning' | 'critical' | 'info';
const LEGACY_TONE: Record<LegacyBadgeTone, PillTone> = { neutral: 'neutral', success: 'emerald', warning: 'amber', critical: 'red', info: 'commit' };

/**
 * The old badge, now a StatusPill. Accepts the old tones (`success` → emerald, `warning` → amber,
 * `critical` → red, `info` → commit) as well as every StatusPill tone. Prefer `StatusPill` in new code.
 */
export function Badge({ children, tone = 'neutral', dot, className, title }: {
  children: ReactNode; tone?: LegacyBadgeTone | PillTone; dot?: boolean; className?: string; title?: string;
}) {
  const pillTone = (tone in LEGACY_TONE ? LEGACY_TONE[tone as LegacyBadgeTone] : tone) as PillTone;
  return <StatusPill tone={pillTone} dot={dot} className={className} title={title}>{children}</StatusPill>;
}

const COUNT_COLOR: Record<'red' | 'advance' | 'commit' | 'neutral', [string, string]> = {
  red: ['var(--status-red)', 'var(--on-color-red)'],
  advance: ['var(--brand-advance)', 'var(--on-color-advance)'],
  commit: ['var(--brand-commit)', 'var(--on-color-commit)'],
  neutral: ['var(--surface-subtle)', 'var(--text-muted)'],
};

/**
 * An 18px count bubble (nav items, unread). Renders nothing for 0. Shows `max+` above `max`.
 * `label` overrides the accessible name ("3 items").
 */
export function CountBadge({ count, max = 9, tone = 'red', label, className }: {
  count: number; max?: number; tone?: 'red' | 'advance' | 'commit' | 'neutral'; label?: string; className?: string;
}) {
  if (!count || count <= 0) return null;
  const [bg, fg] = COUNT_COLOR[tone];
  return <span aria-label={label ?? t('{0} items', count)} style={{ background: bg, color: fg }}
    className={cn('inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-pill px-1 text-[10px] font-semibold leading-none tabular-nums', className)}>
    {count > max ? `${max}+` : count}
  </span>;
}
