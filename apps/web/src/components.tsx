/**
 * The dashboard's shared parts (src/ui/*): shadcn/ui's components on Radix, with this app's tokens and
 * props. Import from here. Plain helpers with no React (src/ui/format.ts) are re-exported too; modules
 * tested under Node import those files directly, with the `.ts` extension.
 */
export {
  Button, ButtonLink, IconButton,
  type ButtonLinkProps, type ButtonProps, type ButtonSize, type ButtonVariant, type IconButtonProps,
} from './ui/button';
export { Avatar } from './ui/avatar';
export { FileCard, FileIcon } from './ui/file-card';
export { fileKind, type FileKind } from './ui/file-kind';
export { categoryColor } from './ui/category';
export { Badge, CategoryPill, CountBadge, StatusPill, softStyle, toneColor, type LegacyBadgeTone, type PillTone, type StatusPillProps } from './ui/status';
export {
  Field, Input, Segmented, Select, Tabs, Textarea, Toggle,
  type FieldProps, type InputProps, type SegmentedOption, type SelectOption, type SelectProps, type TextareaProps, type ToggleProps,
} from './ui/forms';
export {
  Alert, Card, Collapsible, ConfirmDialog, Dialog, Empty, Locked, Modal, PageBar, Skeleton, StatRow, StatTile,
  type CardProps, type DialogProps, type StatTileProps,
} from './ui/surfaces';
export { Tooltip, TooltipProvider } from './ui/tooltip';
export { DataTable, Pager, TableToolbar, type DataTableColumn, type DataTableProps, type PagerProps } from './ui/table';
export { DropdownMenu, type DropdownMenuProps, type MenuItem } from './ui/menu';
export {
  BarChart, BarList, CATEGORICAL, ChartLegend, ChartTooltip, LineChart,
  type BarChartProps, type BarDatum, type ChartSeries, type LineChartProps,
} from './ui/charts';
export { NO_DATE, formatClock, formatDate, formatDateTime, formatRecent, type DateInput } from './ui/format';
