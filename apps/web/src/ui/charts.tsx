import { useId, useState, type ReactNode } from 'react';
import {
  Area, AreaChart, Bar, BarChart as RechartsBarChart, CartesianGrid, Cell, ResponsiveContainer,
  Tooltip as RechartsTooltip, XAxis, YAxis, type TooltipProps,
} from 'recharts';
import { cn } from '../lib';
import { t } from '../i18n/t.ts';

/** At most five series, in this order; a single series is the first. CSS variables, so charts follow the theme. */
export const CATEGORICAL = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)'] as const;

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
  /** A fill under the line that fades out downwards. Default: under the first series only; true for all, false for none. */
  area?: boolean;
  format?(value: number): string;
  /** Formats x labels on the axis and in the tooltip. */
  labelFormat?(label: string): string;
  /** Hide the legend for multi-series charts. */
  legend?: boolean;
  /** Accessible summary of what the chart shows. */
  ariaLabel?: string;
}

/**
 * Curved lines over time. `monotone` still goes through every count and never above or below its two
 * neighbours, so a curve cannot dip under zero or invent a peak.
 */
export function LineChart({ data, xKey = 'label', series = [{ key: 'value', label: t('Value') }], height = 200, area, format = defaultFormat, labelFormat, legend = true, ariaLabel }: LineChartProps) {
  const lines = series.map((entry, index) => ({ ...entry, color: entry.color ?? CATEGORICAL[index % CATEGORICAL.length] }));
  const filled = (index: number) => area ?? index === 0;
  const fade = useId().replace(/:/g, '');
  return <div role="img" aria-label={ariaLabel} className="w-full min-w-0">
    {lines.length > 1 && legend && <ChartLegend className="mb-3" items={lines.map((line) => ({ label: line.label, color: line.color }))}/>}
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data as Record<string, unknown>[]} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
        <defs>{lines.map((line) => <linearGradient key={line.key} id={`${fade}-${line.key}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={line.color} stopOpacity={0.24}/><stop offset="100%" stopColor={line.color} stopOpacity={0.02}/>
        </linearGradient>)}</defs>
        <CartesianGrid vertical={false} stroke="var(--chart-grid)"/>
        <XAxis dataKey={xKey} tick={AXIS_TICK} tickLine={false} axisLine={false} tickMargin={8} minTickGap={12}
          tickFormatter={labelFormat ? (value) => labelFormat(String(value)) : undefined}/>
        <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={36} allowDecimals={false} tickFormatter={(value: number) => format(value)}/>
        <RechartsTooltip cursor={{ stroke: 'var(--border-strong)' }} isAnimationActive={false}
          content={<ChartTooltip format={format} labelFormat={labelFormat}/>}/>
        {lines.map((line, index) => <Area key={line.key} type="monotone" dataKey={line.key} name={line.label}
          stroke={line.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
          fill={filled(index) ? `url(#${fade}-${line.key})` : 'none'} fillOpacity={1}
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
  /** Room for the y labels, in px. Default 36; more for money. */
  axisWidth?: number;
}

/**
 * Bars with 4px rounded ends; hovering one dims the rest to 60%. The tooltip's title is the bar's label.
 * Recharts 2 only sees its direct children: never wrap axes, grid, tooltip or bars in Fragments or components.
 */
export function BarChart({ data, height = 200, categorical, horizontal, format = defaultFormat, valueLabel, ariaLabel, axisWidth = 36 }: BarChartProps) {
  const [active, setActive] = useState<number | null>(null);
  const colorOf = (datum: BarDatum, index: number) => datum.color ?? (categorical ? CATEGORICAL[index % CATEGORICAL.length] : CATEGORICAL[0]);
  const chartHeight = horizontal ? Math.max(height, data.length * 32 + 24) : height;
  return <div role="img" aria-label={ariaLabel} className="w-full min-w-0">
    <ResponsiveContainer width="100%" height={chartHeight}>
      <RechartsBarChart data={data as BarDatum[]} layout={horizontal ? 'vertical' : 'horizontal'} barCategoryGap="25%"
        margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
        onMouseMove={(state) => setActive(typeof state?.activeTooltipIndex === 'number' ? state.activeTooltipIndex : null)}
        onMouseLeave={() => setActive(null)}>
        <CartesianGrid vertical={Boolean(horizontal)} horizontal={!horizontal} stroke="var(--chart-grid)"/>
        {/* One axis per expression, never a Fragment: recharts 2 finds axes only among its direct children. */}
        {horizontal && <XAxis type="number" tick={AXIS_TICK} tickLine={false} axisLine={false} allowDecimals={false} tickFormatter={(value: number) => format(value)}/>}
        {horizontal && <YAxis type="category" dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} width={120}/>}
        {!horizontal && <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} tickMargin={8} minTickGap={12}/>}
        {!horizontal && <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={axisWidth} allowDecimals={axisWidth > 36} tickFormatter={(value: number) => format(value)}/>}
        <RechartsTooltip cursor={false} isAnimationActive={false} content={<ChartTooltip format={format} named={valueLabel !== undefined}/>}/>
        <Bar dataKey="value" maxBarSize={24} name={valueLabel ?? t('Value')} radius={horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]} isAnimationActive={false}>
          {data.map((datum, index) => <Cell key={datum.label} fill={colorOf(datum, index)} fillOpacity={active === null || active === index ? 1 : 0.6}/>)}
        </Bar>
      </RechartsBarChart>
    </ResponsiveContainer>
  </div>;
}

/**
 * How a total splits up, as a plain list: name, bar, number. It replaces the ring: lengths compare at
 * a glance, angles do not, and every number is on screen.
 */
export function BarList({ data, format = defaultFormat, ariaLabel }: { data: ReadonlyArray<BarDatum>; format?(value: number): string; ariaLabel?: string }) {
  const most = Math.max(1e-12, ...data.map((datum) => datum.value));
  return <ul aria-label={ariaLabel} className="m-0 flex list-none flex-col gap-3 p-0">
    {data.map((datum) => <li key={datum.label} className="flex flex-col gap-1.5">
      <span className="flex items-baseline gap-3 text-body">
        <span className="min-w-0 flex-1 truncate text-ink">{datum.label}</span>
        <span className="shrink-0 font-medium tabular-nums text-ink">{format(datum.value)}</span>
      </span>
      <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-pill bg-subtle">
        <span className="block h-full rounded-pill" style={{ width: `${(datum.value / most) * 100}%`, background: datum.color ?? CATEGORICAL[0] }}/>
      </span>
    </li>)}
  </ul>;
}
