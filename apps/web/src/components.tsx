/**
 * The dashboard's shared primitives, built on the INTEC design system (src/ui/*). Import from
 * here. Every name the pages used before the redesign is still exported, either as the new
 * component (with the old props still accepted) or as a thin adapter:
 *
 *   Button (variant `primary` → commit, `danger` → destructive), Card (plain sheet without header
 *   props), Badge (→ StatusPill), StatTile (`hint`/`tone` still accepted), Field, Input, Textarea,
 *   Select, Toggle, Tabs, Segmented, Collapsible, Locked, Alert, Empty, ConfirmDialog, Modal (→ Dialog).
 *
 * Plain helpers with no React (category colours, date formatting) live in src/ui/category.ts and
 * src/ui/format.ts and are re-exported here too; modules tested under Node import those files
 * directly (with the `.ts` extension) instead of this one.
 */
export {
  Button, ButtonLink, IconButton,
  type ButtonLinkProps, type ButtonProps, type ButtonSize, type ButtonVariant, type IconButtonProps,
} from './ui/button';
export { Avatar } from './ui/avatar';
export { FileCard, FileIcon } from './ui/file-card';
export { fileKind, type FileKind } from './ui/file-kind';
export { Badge, CountBadge, StatusPill, toneStyle, type LegacyBadgeTone, type PillTone, type StatusPillProps } from './ui/status';
export {
  Field, Input, Segmented, Select, Tabs, Textarea, Toggle,
  type FieldProps, type InputProps, type SegmentedOption, type SelectOption, type SelectProps, type TextareaProps, type ToggleProps,
} from './ui/forms';
export {
  Alert, Card, Collapsible, ConfirmDialog, Dialog, Empty, Locked, Modal, StatTile, Tooltip,
  type Accent, type CardProps, type DeltaTone, type DialogProps, type StatTileProps,
} from './ui/surfaces';
export { DataTable, Pager, TableToolbar, type DataTableColumn, type DataTableProps, type PagerProps } from './ui/table';
export { DropdownMenu, type DropdownMenuProps, type MenuItem } from './ui/menu';
export {
  BarChart, CATEGORICAL, ChartLegend, ChartTooltip, DonutChart, LineChart,
  type BarChartProps, type BarDatum, type ChartSeries, type DonutChartProps, type LineChartProps,
} from './ui/charts';
export { CATEGORY_CODES, CATEGORY_COLOR, CATEGORY_TONE, categoryColor, categoryTone, type CategoryCode } from './ui/category';
export { NO_DATE, formatClock, formatDate, formatDateTime, formatRecent, type DateInput } from './ui/format';
