import { useState, type ReactNode } from 'react';
import {
  Area, AreaChart, Bar, BarChart as RechartsBarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer,
  Tooltip as RechartsTooltip, XAxis, YAxis, type TooltipProps,
} from 'recharts';
import { cn } from '../lib';
import { t } from '../i18n/t.ts';

/**
 * Categorical palette, at most five series: green, indigo, amber, rose, emerald. A single series
 * is always green. Values are CSS variables, so charts follow the theme.
 */
export const CATEGORICAL = ['var(--brand-advance)', 'var(--brand-commit)', 'var(--status-amber)', 'var(--brand-sales)', 'var(--status-emerald)'] as const;

const AXIS_TICK = { fontSize: 11, fill: 'var(--text-muted)', fontFamily: 'var(--font-numeric)' };
const defaultFormat = (value: number) => value.toLocaleString();

/** The ink tooltip every chart uses: muted label line, then one 600-weight value per series. */
export function ChartTooltip({ active, payload, label, format = defaultFormat, labelFormat, named }: TooltipProps<number, string> & {
  format?(value: number): string; labelFormat?(label: string): ReactNode;
  /** Show the series name ("Conversations: 25") even when there is only one series. Default off. */
  named?: boolean;
}) {
  if (!active || !payload?.length) return null;
  const many = payload.length > 1;
  return <div className="pointer-events-none whitespace-nowrap rounded-sm bg-ink px-2 py-1 text-[12px] leading-[1.4] text-on-ink shadow-floating">
    <div className="opacity-75">{labelFormat ? labelFormat(String(label ?? '')) : label ?? payload[0]?.name}</div>
    {payload.map((entry) => <div key={String(entry.dataKey ?? entry.name)} className="flex items-center gap-1.5 font-semibold tabular-nums">
      {many && <span aria-hidden="true" className="h-2 w-2 rounded-[2px]" style={{ background: entry.color }}/>}
      {many && <span className="font-normal opacity-75">{entry.name}</span>}
      {!many && named && <span className="font-normal opacity-75">{entry.name}:</span>}
      {format(Number(entry.value ?? 0))}
    </div>)}
  </div>;
}

/** Small square-swatch legend, used above multi-series charts. */
export function ChartLegend({ items, className }: { items: ReadonlyArray<{ label: ReactNode; color: string }>; className?: string }) {
  return <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-small text-muted', className)}>
    {items.map((item, index) => <span key={index} className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: item.color }}/>{item.label}
    </span>)}
  </div>;
}

export interface ChartSeries { key: string; label: string; color?: string }

export interface LineChartProps {
  /** Rows with an x label and one numeric field per series. Single series: `{ label, value }`. */
  data: ReadonlyArray<Record<string, string | number | null | undefined>>;
  /** Field holding the x-axis label. Default `label`. */
  xKey?: string;
  /** Series to draw. Default: one green series on `value`. More than one gets the categorical palette and a legend. */
  series?: ReadonlyArray<ChartSeries>;
  /** Default 200. */
  height?: number;
  /** 12% fill under the line. Default on for one series, off for several. */
  area?: boolean;
  format?(value: number): string;
  /** Formats x labels on the axis and in the tooltip. */
  labelFormat?(label: string): string;
  /** Hide the legend for multi-series charts. */
  legend?: boolean;
  /** Accessible summary of what the chart shows. */
  ariaLabel?: string;
  /**
   * Line shape between points. `smooth` (default) is a monotone curve: it never overshoots above a
   * peak or dips below zero, so counts stay honest. `linear` joins points with straight segments.
   */
  curve?: 'smooth' | 'linear';
}

/** Smooth line (with soft area) over time. Horizontal gridlines only, no axis lines, ink tooltip, cursor line. */
export function LineChart({ data, xKey = 'label', series = [{ key: 'value', label: t('Value') }], height = 200, area, format = defaultFormat, labelFormat, legend = true, ariaLabel, curve = 'smooth' }: LineChartProps) {
  const lines = series.map((entry, index) => ({ ...entry, color: entry.color ?? CATEGORICAL[index % CATEGORICAL.length] }));
  const filled = area ?? lines.length === 1;
  return <div role="img" aria-label={ariaLabel} className="w-full min-w-0">
    {lines.length > 1 && legend && <ChartLegend className="mb-3" items={lines.map((line) => ({ label: line.label, color: line.color }))}/>}
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data as Record<string, unknown>[]} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--chart-grid)"/>
        <XAxis dataKey={xKey} tick={AXIS_TICK} tickLine={false} axisLine={false} tickMargin={8} minTickGap={12}
          tickFormatter={labelFormat ? (value) => labelFormat(String(value)) : undefined}/>
        <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={36} allowDecimals={false} tickFormatter={(value: number) => format(value)}/>
        <RechartsTooltip cursor={{ stroke: 'var(--border-strong)' }} isAnimationActive={false}
          content={<ChartTooltip format={format} labelFormat={labelFormat}/>}/>
        {lines.map((line) => <Area key={line.key} type={curve === 'linear' ? 'linear' : 'monotone'} dataKey={line.key} name={line.label}
          stroke={line.color} strokeWidth={2} strokeLinejoin="round"
          fill={line.color} fillOpacity={filled ? 0.12 : 0}
          dot={false} activeDot={{ r: 4, fill: 'var(--surface-card)', stroke: line.color, strokeWidth: 2 }}
          isAnimationActive={false}/>)}
      </AreaChart>
    </ResponsiveContainer>
  </div>;
}

export interface BarDatum { label: string; value: number; color?: string }

export interface BarChartProps {
  data: ReadonlyArray<BarDatum>;
  /** Default 200 (ignored per bar when `horizontal`: then 32px per bar). */
  height?: number;
  /** One palette colour per bar instead of all green. */
  categorical?: boolean;
  /** Bars run left to right with labels on the left — better for long category names. */
  horizontal?: boolean;
  format?(value: number): string;
  /** What each bar counts, shown in the tooltip as "Conversations: 25". Default "Value", shown as the bare number. */
  valueLabel?: string;
  ariaLabel?: string;
}

/**
 * Bars with 4px rounded ends; hovering one dims the rest to 60%. The tooltip's title is the bar's label.
 * Recharts 2 only sees its direct children: never wrap axes, grid, tooltip or bars in Fragments or components.
 */
export function BarChart({ data, height = 200, categorical, horizontal, format = defaultFormat, valueLabel, ariaLabel }: BarChartProps) {
  const [active, setActive] = useState<number | null>(null);
  const colorOf = (datum: BarDatum, index: number) => datum.color ?? (categorical ? CATEGORICAL[index % CATEGORICAL.length] : 'var(--brand-advance)');
  const chartHeight = horizontal ? Math.max(height, data.length * 32 + 24) : height;
  return <div role="img" aria-label={ariaLabel} className="w-full min-w-0">
    <ResponsiveContainer width="100%" height={chartHeight}>
      <RechartsBarChart data={data as BarDatum[]} layout={horizontal ? 'vertical' : 'horizontal'} barCategoryGap="40%"
        margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
        onMouseMove={(state) => setActive(typeof state?.activeTooltipIndex === 'number' ? state.activeTooltipIndex : null)}
        onMouseLeave={() => setActive(null)}>
        <CartesianGrid vertical={horizontal} horizontal={!horizontal} stroke="var(--chart-grid)"/>
        {/* One axis per expression, never a Fragment: recharts 2 finds axes only among its direct children. */}
        {horizontal && <XAxis type="number" tick={AXIS_TICK} tickLine={false} axisLine={false} allowDecimals={false} tickFormatter={(value: number) => format(value)}/>}
        {horizontal && <YAxis type="category" dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} width={120}/>}
        {!horizontal && <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} tickMargin={8} interval={0}/>}
        {!horizontal && <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={36} allowDecimals={false} tickFormatter={(value: number) => format(value)}/>}
        <RechartsTooltip cursor={false} isAnimationActive={false} content={<ChartTooltip format={format} named={valueLabel !== undefined}/>}/>
        <Bar dataKey="value" name={valueLabel ?? t('Value')} radius={horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]} isAnimationActive={false}>
          {data.map((datum, index) => <Cell key={datum.label} fill={colorOf(datum, index)} fillOpacity={active === null || active === index ? 1 : 0.6}/>)}
        </Bar>
      </RechartsBarChart>
    </ResponsiveContainer>
  </div>;
}

export interface DonutChartProps {
  data: ReadonlyArray<BarDatum>;
  /** Diameter in px. Default 160. */
  size?: number;
  /** Ring thickness in px. Default 22. */
  thickness?: number;
  /** Small muted line in the centre. Default "Total". */
  centerLabel?: ReactNode;
  /** Big number in the centre. Default: the sum. Hovering a segment shows that segment instead. */
  centerValue?: ReactNode;
  /** Legend list to the right with values. Default on. */
  legend?: boolean;
  format?(value: number): string;
  ariaLabel?: string;
}

/** A ring with 2px gaps between segments, the total in the middle, and a legend with values. */
export function DonutChart({ data, size = 160, thickness = 22, centerLabel = t('Total'), centerValue, legend = true, format = defaultFormat, ariaLabel }: DonutChartProps) {
  const [active, setActive] = useState<number | null>(null);
  const total = data.reduce((sum, datum) => sum + datum.value, 0);
  const segments = data.map((datum, index) => ({ ...datum, color: datum.color ?? CATEGORICAL[index % CATEGORICAL.length] }));
  const outer = size / 2;
  const inner = outer - thickness;
  // A 2px gap at the ring's mid radius, expressed as the angle recharts wants.
  const gapAngle = segments.filter((segment) => segment.value > 0).length > 1 ? (2 / (outer - thickness / 2)) * (180 / Math.PI) : 0;
  const current = active !== null ? segments[active] : null;
  return <div role="img" aria-label={ariaLabel} className="flex flex-wrap items-center gap-6">
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <PieChart width={size} height={size}>
        <Pie data={[{ value: 1 }]} dataKey="value" cx="50%" cy="50%" innerRadius={inner} outerRadius={outer} stroke="none" fill="var(--chart-grid)" isAnimationActive={false}/>
        {total > 0 && <Pie data={segments} dataKey="value" nameKey="label" cx="50%" cy="50%" innerRadius={inner} outerRadius={outer}
          startAngle={90} endAngle={-270} paddingAngle={gapAngle} stroke="none" isAnimationActive={false}
          onMouseEnter={(_, index) => setActive(index)} onMouseLeave={() => setActive(null)}>
          {segments.map((segment, index) => <Cell key={segment.label} fill={segment.color}
            style={{ transition: 'opacity var(--duration-fast) var(--ease-standard)' }}
            opacity={active === null || active === index ? 1 : 0.5}/>)}
        </Pie>}
      </PieChart>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
        <div className="text-[18px] font-semibold leading-[1.2] tracking-[-0.01em] text-ink tabular-nums">
          {current ? format(current.value) : centerValue ?? format(total)}
        </div>
        <div className="text-caption leading-[1.4] text-muted">{current ? current.label : centerLabel}</div>
      </div>
    </div>
    {legend && <div className="flex min-w-[160px] flex-1 flex-col gap-3">
      {segments.map((segment, index) => <div key={segment.label}
        onMouseEnter={() => setActive(index)} onMouseLeave={() => setActive(null)}
        className="flex items-center gap-2 text-body text-ink transition-opacity duration-fast"
        style={{ opacity: active === null || active === index ? 1 : 0.5 }}>
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: segment.color }}/>
        <span className="min-w-0 flex-1 truncate">{segment.label}</span>
        <span className="font-medium tabular-nums">{format(segment.value)}</span>
      </div>)}
    </div>}
  </div>;
}

