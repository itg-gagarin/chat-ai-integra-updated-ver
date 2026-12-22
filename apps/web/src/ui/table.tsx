import { useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../lib';
import { Button } from './button';

export interface DataTableColumn<T> {
  /** Unique per column; also the row field shown when there is no `render`. */
  key: string;
  /** Sentence-case header text. */
  label: ReactNode;
  align?: 'left' | 'right' | 'center';
  width?: number | string;
  /** IBM-Plex-weight 500 figures (codes, IDs). Tabular figures are on for every cell anyway. */
  mono?: boolean;
  /** Muted text (secondary columns such as dates). */
  muted?: boolean;
  /** Pins the column to the right edge while the table scrolls sideways (row actions). */
  sticky?: 'right';
  /** Lets a cell wrap instead of staying on one line. */
  wrap?: boolean;
  className?: string;
  render?(row: T, index: number): ReactNode;
}

export interface DataTableProps<T> {
  columns: ReadonlyArray<DataTableColumn<T>>;
  rows: ReadonlyArray<T>;
  /** Stable key per row. */
  rowKey(row: T, index: number): string;
  /** Makes rows clickable (and focusable; Enter opens). */
  onRowClick?(row: T): void;
  /** Highlights one row (hover fill + 3px green edge). */
  selectedKey?: string | null;
  /** Shown in a single full-width row when `rows` is empty. Say what the table is for. */
  empty?: ReactNode;
  /** Row height: 40 (default), 44 or 48. */
  rowHeight?: 40 | 44 | 48;
  /** Scroll height of the body; the header stays frozen. Omit to let the page scroll. */
  maxHeight?: number | string;
  /**
   * Client-side paging with a rows-per-page footer (the design system's default, 10/20/50).
   * For server paging leave this off and render `<Pager>` yourself.
   */
  paginate?: boolean | { pageSizes?: number[]; defaultPageSize?: number };
  /** Anything under the table inside the same frame, e.g. a server-side `<Pager>`. */
  footer?: ReactNode;
  /**
   * Extra classes per body row, e.g. a dimmed archived row. Cells are styled by the table, so
   * target them: `'[&>td:not(:last-child)]:opacity-60'` dims every cell but the row actions.
   */
  rowClassName?(row: T, index: number): string | undefined;
  /** Accessible table caption (visually hidden). */
  caption?: string;
  /** Minimum table width (e.g. 880) so a wide table scrolls sideways instead of squeezing. */
  minWidth?: number | string;
  className?: string;
}

/**
 * The INTEC table: frozen header, sentence-case muted headers, 40px rows with a hairline between,
 * row hover fill, tabular figures. Put it inside `<Card padding={0}>` for the standard frame.
 * The same look is available as plain CSS: `<table className="data-table">`.
 */
export function DataTable<T>({ columns, rows, rowKey, onRowClick, selectedKey, empty = 'Nothing to show yet.', rowHeight = 40, maxHeight, paginate, footer, rowClassName, caption, minWidth, className }: DataTableProps<T>) {
  const options = typeof paginate === 'object' ? paginate : {};
  const pageSizes = options.pageSizes ?? [10, 20, 50];
  const [pageSize, setPageSize] = useState(options.defaultPageSize ?? pageSizes[0]);
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages);
  const view = useMemo(() => paginate ? rows.slice((current - 1) * pageSize, current * pageSize) : rows, [rows, paginate, current, pageSize]);
  const align = (value?: 'left' | 'right' | 'center') => value === 'right' ? 'text-right' : value === 'center' ? 'text-center' : 'text-left';

  return <div className={cn('flex min-w-0 flex-col', className)}>
    <div className="scrollbar overflow-auto" style={maxHeight !== undefined ? { maxHeight } : undefined}>
      <table className={cn('data-table', rowHeight === 44 && 'data-table-44', rowHeight === 48 && 'data-table-48')} style={minWidth !== undefined ? { minWidth } : undefined}>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr>{columns.map((column) => <th key={column.key} scope="col" style={{ width: column.width }}
            className={cn(align(column.align), column.sticky === 'right' && 'right-0 z-[2]')}>{column.label}</th>)}</tr>
        </thead>
        <tbody>
          {view.length === 0 && <tr><td colSpan={columns.length} className="!h-auto px-4 py-10 text-center text-muted">{empty}</td></tr>}
          {view.map((row, index) => {
            const key = rowKey(row, index);
            const selected = selectedKey != null && key === selectedKey;
            return <tr key={key}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              onKeyDown={onRowClick ? (event) => { if (event.key === 'Enter') onRowClick(row); } : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              aria-selected={selectedKey !== undefined ? selected : undefined}
              className={cn(onRowClick && 'cursor-pointer', selected && '[&>td]:bg-hover [&>td:first-child]:shadow-[inset_3px_0_0_var(--brand-advance)]', rowClassName?.(row, index))}>
              {columns.map((column) => <td key={column.key}
                className={cn(align(column.align), !column.wrap && 'whitespace-nowrap', column.mono && 'font-medium', column.muted && 'text-muted',
                  column.sticky === 'right' && 'sticky right-0 bg-card', column.className)}>
                {column.render ? column.render(row, index) : String((row as Record<string, unknown>)[column.key] ?? '')}
              </td>)}
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    {paginate && <Pager page={current} pageSize={pageSize} total={rows.length} pageSizes={pageSizes}
      onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}/>}
    {footer}
  </div>;
}

export interface PagerProps {
  /** 1-based. */
  page: number;
  pageSize: number;
  /** Total rows across all pages. */
  total: number;
  onPageChange(page: number): void;
  /** Omit to hide the rows-per-page select. */
  onPageSizeChange?(size: number): void;
  pageSizes?: number[];
  /** Disables Previous/Next while a page is loading. */
  busy?: boolean;
  className?: string;
}

/** "Rows [10] · 1–10 of 43 · Previous [1] Next". Works for server paging (state lives with the caller). */
export function Pager({ page, pageSize, total, onPageChange, onPageSizeChange, pageSizes = [10, 20, 50], busy, className }: PagerProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  return <div className={cn('flex flex-wrap items-center gap-3 px-4 py-3 text-small text-muted', className)}>
    {onPageSizeChange && <label className="flex items-center gap-2">
      <span>Rows</span>
      <select className="field min-h-7 w-16 py-[4px] pl-2 text-small" value={pageSize} onChange={(event) => onPageSizeChange(Number(event.target.value))}>
        {pageSizes.map((size) => <option key={size} value={size}>{size}</option>)}
      </select>
    </label>}
    <span className="flex-1 tabular-nums">{from}–{to} of {total.toLocaleString()}</span>
    <div className="flex items-center gap-2">
      <Button variant="outline" size="sm" icon={ChevronLeft} disabled={busy || page <= 1} onClick={() => onPageChange(page - 1)}>Previous</Button>
      <span className="inline-flex h-7 min-w-6 items-center justify-center rounded-sm bg-subtle px-1.5 text-[12px] font-semibold text-ink tabular-nums" aria-current="page">{page}</span>
      <Button variant="outline" size="sm" iconRight={ChevronRight} disabled={busy || page >= pages} onClick={() => onPageChange(page + 1)}>Next</Button>
    </div>
  </div>;
}
