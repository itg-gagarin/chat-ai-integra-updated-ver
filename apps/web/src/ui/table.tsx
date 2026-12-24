import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { cn } from '../lib';
import { IconButton } from './button';
import { Select } from './forms';
import { pageWindow } from './pages';
import { t } from '../i18n/t.ts';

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
  /**
   * On a phone a row is a card: the first column is its title and the others stand under it with
   * their label. `aside` puts a column's value beside the title, for the one number a row is about;
   * `wide` gives it a line of its own; `hidden` leaves it out.
   */
  phone?: 'aside' | 'wide' | 'hidden';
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
  /** Highlights one row (hover fill). */
  selectedKey?: string | null;
  /** Shown in a single full-width row when `rows` is empty. Say what the table is for. */
  empty?: ReactNode;
  /** Row height: 40 (default), 44, 48, or 56 for a list of people or things that is read row by row. */
  rowHeight?: 40 | 44 | 48 | 56;
  /** Scroll height of the body; the header stays frozen. Omit to let the page scroll. */
  maxHeight?: number | string;
  /**
   * Client-side paging with a rows-per-page footer (the design system's default, 10/20/50), shown
   * once there are more rows than the smallest page.
   * For server paging leave this off and render `<Pager>` yourself.
   */
  paginate?: boolean | { pageSizes?: number[]; defaultPageSize?: number };
  /** With `paginate`: turns to the page that holds this row, e.g. the one just saved. */
  revealKey?: string | null;
  /** Anything under the table inside the same frame, e.g. a server-side `<Pager>`. */
  footer?: ReactNode;
  /**
   * Extra classes per body row, e.g. a dimmed archived row. Cells are styled by the table, so
   * target them: `'[&>td:not(:last-child)]:opacity-60'` dims every cell but the row actions.
   */
  rowClassName?(row: T, index: number): string | undefined;
  /** On a phone, rows that only need their title and `aside`, e.g. those with nothing counted. */
  phoneQuiet?(row: T): boolean;
  /** Accessible table caption (visually hidden). */
  caption?: string;
  /** Minimum table width (e.g. 880) so a wide table scrolls sideways instead of squeezing. Not on a phone, where rows are cards. */
  minWidth?: number | string;
  className?: string;
}

/**
 * The table: frozen header, sentence-case muted headers, 40px rows with a hairline between,
 * row hover fill, tabular figures. Put it inside `<Card padding={0}>` for the standard frame.
 * The same look is available as plain CSS: `<table className="data-table">`.
 */
export function DataTable<T>({ columns, rows, rowKey, onRowClick, selectedKey, empty = t('Nothing to show yet.'), rowHeight = 40, maxHeight, paginate, revealKey, footer, rowClassName, phoneQuiet, caption, minWidth, className }: DataTableProps<T>) {
  const options = typeof paginate === 'object' ? paginate : {};
  const pageSizes = options.pageSizes ?? [10, 20, 50];
  const [pageSize, setPageSize] = useState(options.defaultPageSize ?? pageSizes[0]);
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages);
  const view = useMemo(() => paginate ? rows.slice((current - 1) * pageSize, current * pageSize) : rows, [rows, paginate, current, pageSize]);
  // A search that shortens the list leaves the reader on its last page, also after the search is cleared.
  useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);
  useEffect(() => {
    const index = revealKey == null ? -1 : rows.findIndex((row, at) => rowKey(row, at) === revealKey);
    if (index >= 0) setPage(Math.floor(index / pageSize) + 1);
    // Only a newly revealed row turns the page; paging on from it must not snap back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealKey]);
  const align = (value?: 'left' | 'right' | 'center') => value === 'right' ? 'text-right' : value === 'center' ? 'text-center' : 'text-left';

  const place = (column: DataTableColumn<T>, index: number) => column.sticky === 'right' ? 'cell-actions' : index === 0 ? 'cell-title'
    : column.phone === 'aside' ? 'cell-aside' : column.phone === 'hidden' ? 'max-md:!hidden' : column.phone === 'wide' || column.wrap ? 'cell-wide' : '';

  return <div className={cn('flex min-w-0 flex-col', className)}>
    <div className="scrollbar relative overflow-auto" style={maxHeight !== undefined ? { maxHeight } : undefined}>
      {/* The roles are spelled out because a phone's cards change `display`, which drops them. */}
      <table role="table" className={cn('data-table', rowHeight === 44 && 'data-table-44', rowHeight === 48 && 'data-table-48', rowHeight === 56 && 'data-table-56')} style={minWidth !== undefined ? { minWidth } : undefined}>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead role="rowgroup">
          <tr role="row">{columns.map((column, at) => <th role="columnheader" key={column.key} scope="col" style={{ width: column.width }}
            className={cn(place(column, at), align(column.align), column.sticky === 'right' && 'right-0 z-[2]')}>{column.label}</th>)}</tr>
        </thead>
        <tbody role="rowgroup">
          {view.length === 0 && <tr role="row"><td role="cell" colSpan={columns.length} className="cell-empty !h-auto px-4 py-10 text-center text-muted">{empty}</td></tr>}
          {view.map((row, index) => {
            const key = rowKey(row, index);
            const selected = selectedKey != null && key === selectedKey;
            return <tr role="row" key={key}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              onKeyDown={onRowClick ? (event) => { if (event.key === 'Enter') onRowClick(row); } : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              aria-selected={selectedKey !== undefined ? selected : undefined}
              className={cn(phoneQuiet?.(row) && 'quiet', onRowClick && 'cursor-pointer', selected && '[&>td]:bg-tint', rowClassName?.(row, index))}>
              {columns.map((column, at) => <td role="cell" key={column.key}
                className={cn(place(column, at), align(column.align), !column.wrap && 'whitespace-nowrap', column.mono && 'font-medium', column.muted && 'text-muted',
                  column.sticky === 'right' && 'sticky right-0 bg-card', column.className)}>
                {at > 0 && !column.sticky && column.phone !== 'aside' && <span className="cell-label">{column.label}</span>}
                {column.render ? column.render(row, index) : String((row as Record<string, unknown>)[column.key] ?? '')}
              </td>)}
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    {paginate && rows.length > Math.min(...pageSizes) && <Pager page={current} pageSize={pageSize} total={rows.length} pageSizes={pageSizes}
      onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}/>}
    {footer}
  </div>;
}

/**
 * The row above a table inside its card: search and filters on the left, the one thing to add on the
 * right (`action`). With it the card needs no title of its own when the page or tab already names it.
 */
export function TableToolbar({ children, action }: { children?: ReactNode; action?: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-3 border-b border-hairline px-4 py-4 sm:px-5">
    {children}
    {action && <div className="ml-auto flex items-center gap-2">{action}</div>}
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

/** "Rows per page [10] · 1–10 of 43 · « ‹ 1 2 3 › »". Works for server paging (state lives with the caller). */
export function Pager({ page, pageSize, total, onPageChange, onPageSizeChange, pageSizes = [10, 20, 50], busy, className }: PagerProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  const step = (icon: typeof ChevronLeft, label: string, to: number) =>
    <IconButton icon={icon} label={label} variant="ghost" size={28} disabled={busy || to < 1 || to > pages || to === page} onClick={() => onPageChange(to)}/>;
  return <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 text-small text-muted', className)}>
    {onPageSizeChange && <div className="flex items-center gap-2">
      <span>{t('Rows per page')}</span>
      <Select compact className="min-h-7 w-16 py-[4px] pl-2" aria-label={t('Rows per page')} value={String(pageSize)} options={pageSizes.map(String)} onChange={(event) => onPageSizeChange(Number(event.target.value))}/>
    </div>}
    <span className="flex-1 tabular-nums">{from}–{to}{' '}{t('of')}{' '}{total.toLocaleString()}</span>
    <nav aria-label={t('Pages')} className="flex items-center gap-0.5">
      <span className="max-md:hidden">{step(ChevronsLeft, t('First page'), 1)}</span>
      {step(ChevronLeft, t('Previous page'), page - 1)}
      {pageWindow(page, pages).map((number) => <button key={number} type="button" aria-label={t('Page {0}', number)} aria-current={number === page ? 'page' : undefined}
        disabled={busy} onClick={() => number !== page && onPageChange(number)}
        className={cn('h-7 min-w-7 rounded-sm px-1.5 max-lg:h-10 max-lg:min-w-9 text-small font-medium tabular-nums transition-colors duration-fast focus-visible:shadow-focus focus-visible:outline-none',
          number === page ? 'bg-tint-strong text-on-tint' : 'text-muted hover:bg-subtle hover:text-ink')}>{number}</button>)}
      {step(ChevronRight, t('Next page'), page + 1)}
      <span className="max-md:hidden">{step(ChevronsRight, t('Last page'), pages)}</span>
    </nav>
  </div>;
}
