import type { CSSProperties, ReactNode } from 'react';
import { cn } from '../lib';
import { t } from '../i18n/t.ts';

/** State colours for pills. `advance` is the green ink-on-tint pill, `sales` is rose (ownership). */
export type PillTone = 'neutral' | 'advance' | 'commit' | 'sales' | 'amber' | 'emerald' | 'red';

const PILL_COLOR: Record<PillTone, [hue: string, onHue: string]> = {
  neutral: ['var(--slate-500)', 'var(--white)'],
  advance: ['var(--brand-advance)', 'var(--on-color-advance)'],
  commit: ['var(--brand-commit)', 'var(--on-color-commit)'],
  sales: ['var(--brand-sales)', 'var(--on-color-sales)'],
  amber: ['var(--status-amber)', 'var(--on-color-amber)'],
  emerald: ['var(--status-emerald)', 'var(--on-color-emerald)'],
  red: ['var(--status-red)', 'var(--on-color-red)'],
};

/**
 * How much of the hue goes into a pill's text colour (the rest is ink). The design system uses 78%;
 * amber gets 70% because 78% amber on its own tint is only 4.4:1 in the light theme (WCAG AA needs
 * 4.5; 70% gives 5.1). User decision, 2026-10-23.
 */
const TEXT_HUE_SHARE: Partial<Record<PillTone, number>> = { amber: 70 };

/** The soft 10% tint and the text colour the design system derives for a state hue. */
export function toneStyle(tone: PillTone): CSSProperties {
  const [hue] = PILL_COLOR[tone];
  return {
    background: `color-mix(in oklch, ${hue} 10%, var(--surface-card))`,
    color: tone === 'advance' ? 'var(--text-on-tint)' : `color-mix(in oklch, ${hue} ${TEXT_HUE_SHARE[tone] ?? 78}%, var(--text-default))`,
  };
}

export interface StatusPillProps {
  /** Default `neutral`. */
  tone?: PillTone;
  /** Prefixes a 5px dot in the full hue. */
  dot?: boolean;
  /** Full-colour fill instead of the soft tint. Rarely needed. */
  solid?: boolean;
  /** Coloured text without the tint, for a status column where a pill in every row is too much. */
  plain?: boolean;
  children?: ReactNode;
  className?: string;
  /** Native tooltip, e.g. the reason behind a state. */
  title?: string;
}

/** A 20px state pill: 11px / 500, soft tint, no visible border. Short nouns: "Sent", "Failed", "Waiting agent". */
export function StatusPill({ tone = 'neutral', dot, solid, plain, children, className, title }: StatusPillProps) {
  const [hue, onHue] = PILL_COLOR[tone] ?? PILL_COLOR.neutral;
  const style: CSSProperties = solid ? { background: hue, color: onHue } : plain ? { color: toneStyle(tone).color } : toneStyle(tone);
  return <span title={title} style={style}
    className={cn('inline-flex h-5 shrink-0 items-center gap-[5px] whitespace-nowrap rounded-pill px-2 text-[11px] font-medium leading-none', plain && 'px-0 text-[13px]', className)}>
    {dot && <span aria-hidden="true" className="h-[5px] w-[5px] shrink-0 rounded-full" style={{ background: solid ? onHue : hue }}/>}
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
