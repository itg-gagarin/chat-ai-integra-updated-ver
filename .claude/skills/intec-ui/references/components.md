# Foundation inventory — use this, not that

Everything below is exported from `apps/web/src/components.tsx` (which re-exports `src/ui/*`).
Pages import from `'../components'` (or `'../../components'`). The JSDoc in `src/ui/*` is the
long form; this file is the map. If a name here disagrees with the code, the code wins — fix this
file.

## Contents
- Actions: Button, ButtonLink, IconButton, DropdownMenu
- Status: StatusPill, Badge, CountBadge, toneStyle, Avatar
- Forms: Field, Input, Textarea, Select, Toggle, Segmented, Tabs
- Surfaces: Card, StatTile, Dialog, Modal, ConfirmDialog, Tooltip, Empty, Alert, Locked, Collapsible
- Data: DataTable, TableToolbar, Pager
- Charts: LineChart, BarChart, DonutChart, CATEGORICAL, ChartTooltip, ChartLegend
- Plain helpers: ui/category.ts, ui/format.ts
- Outside components.tsx: shell, theme, toast, lib, auth
- Page-level shared parts (not foundation)
- Use this, not that

## Actions (`src/ui/button.tsx`, `src/ui/menu.tsx`)

**`Button`** — `variant`, `size`, `icon`, `iconRight`, `fullWidth`, `loading`, plus every native
`<button>` prop. `type` defaults to `"button"`.
- `variant`: `advance` (signal green, the one forward action per screen) · `commit` (indigo, saving
  inside a card or dialog) · `secondary` (green tint) · `outline` (white + hairline, the normal
  secondary action) · `ghost` (no fill until hover, tertiary / "See all") · `destructive` (red).
  `primary` and `danger` are old names for `commit` and `destructive` — do not use them in new code.
  The default is `commit`; always pass `variant` explicitly.
- `size`: `sm` 28px / 12px text, `md` 32px / 13px (default), `lg` 36px.
- `icon` / `iconRight`: a Lucide component (`icon={Save}`), drawn at 15px (14px at `sm`).
- `loading`: the leading icon spins (a spinner appears when there is none) and `aria-busy` is set.
  It does **not** disable; add `disabled` when a second click must be blocked.
```tsx
<Button variant="outline" icon={RefreshCw} loading={q.isFetching} disabled={q.isFetching} onClick={() => q.refetch()}>Refresh</Button>
<Button variant="commit" icon={Save} disabled={busy || !dirty} onClick={save}>{busy ? 'Saving…' : 'Save draft'}</Button>
```

**`ButtonLink`** — react-router `Link` with Button's look: `to` + `variant`, `size`, `icon`,
`iconRight`, `fullWidth` (no `loading`). Use for navigation that looks like a button.
```tsx
<ButtonLink to="/conversations" variant="ghost" size="sm" iconRight={ArrowRight}>All conversations</ButtonLink>
```

**`IconButton`** — `icon` (required), `label` (required: aria-label + native tooltip), `variant`
`outline` (default) | `ghost`, `size` in px (32 default, 28 in dense rows and headers), `loading`.
```tsx
<IconButton icon={Pencil} variant="ghost" size={28} label={`Edit ${pic.name}`} onClick={…}/>
```

**`DropdownMenu`** — an icon trigger that opens a portal menu (never clipped by a card or a
scrolling table; flips above when there is no room; full keyboard support; focus returns to the
trigger). Props: `label` (required, e.g. `` `Actions for ${doc.title}` ``), `items: MenuItem[]`,
`icon` (default `Ellipsis`), `variant` (default `ghost`), `size` (default 28), `align`
`end` (default) | `start`, `width` (default 220), `className`.
`MenuItem`: `{ label, icon?, onSelect(), disabled?, destructive?, hint? }` — sentence case, the
action on the object; destructive items last.

## Status (`src/ui/status.tsx`)

**`StatusPill`** — `tone` (`PillTone`: `neutral` (default) · `advance` · `commit` · `sales` ·
`amber` · `emerald` · `red`), `dot` (5px dot in the full hue), `solid` (rare), `title`, `className`.
20px, 11px / 500, soft 10% tint. Text is short nouns: "Sent", "Failed", "Needs review".

`plain` drops the tint: coloured text with a dot, for a status column.

**`Avatar`** — `name`, `id` (address or number: it picks the colour, so pass it when there is one), `size` 32 (default) / 28 / 40, `channel` (`whatsapp` / `email` mark at the corner): initials in front of a person's name, on a colour of their own (`ui/avatar-tone.ts`).

**`Badge`** — old adapter over StatusPill; also accepts `success`/`warning`/`critical`/`info`.
Prefer `StatusPill` in new code.

**`CountBadge`** — `count`, `max` (default 9 → "9+"), `tone` `red` (default) | `advance` | `commit`
| `neutral`, `label` (accessible name). Renders nothing for 0. Used as a `Tabs` badge.

**`toneStyle(tone)`** — the `{ background, color }` soft-tint pair for a `PillTone`, for a custom
element that must match a pill (e.g. `Locked`, the StatTile delta).

## Forms (`src/ui/forms.tsx`)

**`Field`** — `label`, `hint`, `error` (replaces hint, `role="alert"`), `htmlFor`, `className`.
Wrap any custom control in it. With `htmlFor` it renders a `<div>` + `<label htmlFor>`.

**`Input`** — `label`, `hint`, `error` (red border + `aria-invalid` + message), `icon` (Lucide,
inside left), `suffix` (node inside right), `mono` (IBM Plex Mono 12px for codes/numbers),
`compact` (32px instead of 36px — toolbars, table filters), `wrapperClassName`, plus native input
props; a `ref` reaches the `<input>` (react-hook-form `register()` works). With `label`/`hint`/
`error` set it wraps itself in a Field — do not also wrap it in `<Field>`.
```tsx
<Input compact icon={Search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search documents" aria-label="Search documents" className="w-60"/>
```

**`Textarea`** — same extras as Input minus `icon`/`suffix`/`compact`; resizes vertically.

**`Select`** — native `<select>` (OS list, never clipped). `options` (strings or
`{ value, label, disabled? }`), `placeholder` (empty disabled first option), `label`, `hint`,
`error`, `compact`, `wrapperClassName`; `<option>` children still work.

**`Toggle`** — `checked`, `onChange(next: boolean)`, `label`, `hint`, `disabled`, `ariaLabel`
(required when there is no visible label, e.g. a table column), `id`, `className`. 36×20, green
when on. Its checkbox is `sr-only` (absolute): put a scrolling table that holds Toggles inside a
`relative` scroller or the page widens.

**`Segmented`** — `value`, `onChange(next)`, `options: { id, label, count? }[]`, `label`
(required accessible group name), `size` `md` (default, 28px) | `sm` (24px), `className`. A radio
group: arrows move. For time ranges, filters, layouts — 2 to ~6 options.

**`Tabs`** — `value`, `onChange(next)`, `tabs: { id, label, badge? }[]`, `className`. Underlined
tabs for panels inside a page (Category routing). Vertical settings-style tabs are a page pattern,
not this component (see patterns.md).

## Surfaces (`src/ui/surfaces.tsx`)

**`Card`** — `title`, `subtitle`, `icon` (muted 16px), `actions` (right side of the header),
`footer` (hairline bar, right-aligned), `padding` (default 20 when there is a header/footer; `0`
for a full-width table or list), `spine` (3px top edge in an `Accent`; use sparingly),
`bodyClassName`, plus `<section>` props. With none of title/subtitle/icon/actions/footer/padding
it is a plain sheet with no padding. Structured cards are `overflow-hidden`; add
`overflow-visible` only when something must escape (menus do not need it — they portal).

**`StatTile`** — `label`, `value`, `unit`, `delta` (string|number; colour follows the sign),
`deltaTone` (`emerald` · `red` · `amber` · `neutral`), `caption`, `accent` (`Accent`: `advance`
(default) · `commit` · `sales` · `amber` · `emerald` · `red` · `none`), `children`, `className`.
Old props `hint` (= caption) and `tone` still work. Only show a delta the API really provides.

**`Dialog`** — `open` (default true), `title` (also the accessible name), `description`,
`onClose`, `footer`, `width` (default 480), `busy` (cannot be dismissed), `role` `dialog` |
`alertdialog`, `hideClose`, `children`. Portalled to `<body>`, focus moves in and back.

**`Modal`** — old adapter (`size` `md` 520 / `lg` 672). Use `Dialog` in new code.

**`ConfirmDialog`** — `title`, `body`, `confirmLabel`, `cancelLabel` (default "Cancel"), `tone`
`danger` (default, red) | `primary` (indigo), `busy`, `onConfirm`, `onCancel`. Focus lands on the
panel, never on the confirm button.

**`Tooltip`** — `content`, `placement` `top` | `bottom`, `children`, `className`. Ink tooltip on
hover and focus. For icon buttons the `label` tooltip is enough; for disabled buttons put a native
`title` on a wrapping `<span className="inline-flex">`.

**`Empty`** — `title`, `body`, `icon`, `action`, `className`. Says what the screen is for.

**`Alert`** — `tone` (`info` · `success` · `warning` · `critical`; critical gets
`role="alert"`), `title`, `children`, `action`, `className`. Inline notice in a page or card.

**`Locked`** — `children`, `className`. Amber note for a rule the server enforces or a role
restriction ("Only a super admin can archive or delete documents.").

**`Collapsible`** — `title`, `summary`, `children`, `defaultOpen`, `id` (required), `tone`
`default` | `locked`, `className`. A real disclosure button.

Types: `Accent`, `CardProps`, `DeltaTone`, `DialogProps`, `StatTileProps`.

## Data (`src/ui/table.tsx`)

**`DataTable<T>`** — `columns`, `rows`, `rowKey(row, i)`, `onRowClick` (rows become focusable,
Enter opens), `selectedKey` (hover fill + 3px green edge), `empty` (node for zero rows — say what
the table is for), `rowHeight` 40 (default) | 44 | 48, `maxHeight` (body scrolls, header frozen),
`paginate` (client paging, 10/20/50; leave off for server paging), `footer` (e.g. a `Pager`),
`rowClassName(row, i)` (e.g. dimmed archived rows `'[&>td:not(:last-child)]:opacity-60'`),
`caption` (sr-only), `minWidth` (e.g. 880: scrolls sideways instead of squeezing), `className`.
Column (`DataTableColumn<T>`): `key`, `label` (sentence case; wrap in `<span title>` to explain),
`align`, `width`, `mono`, `muted`, `sticky: 'right'` (row actions), `wrap`, `className`,
`render(row, i)`. Put it in `<Card padding={0}>`.

`rowHeight={56}` is the default choice for a list of people or things; `revealKey` turns a paginated table
to the row just saved. The client pager shows once there are more rows than the smallest page.

**`TableToolbar`** — the row above a table in its card: search and filters as children, the add button as `action`.

**`Pager`** — `page` (1-based), `pageSize`, `total`, `onPageChange`, `onPageSizeChange` (omit to
hide the size select), `pageSizes` (default `[10, 20, 50]`), `busy`, `className`. State lives with
the caller (URL for server paging).

Plain CSS alternative when DataTable cannot express the rows (grouped rows, colSpan headers):
`<table className="data-table data-table-44">` inside a `scrollbar relative overflow-x-auto`
wrapper with a `min-w-[…]` on the table (see `pages/settings/pic-directory.tsx`).

## Charts (`src/ui/charts.tsx`, recharts)

- **`LineChart`** — `data` (rows), `xKey` (default `label`), `series: { key, label, color? }[]`
  (default one green series on `value`; several get CATEGORICAL + a legend), `height` (200),
  `area`, `format`, `labelFormat`, `legend`, `ariaLabel`, `curve` (`'smooth'` default: a monotone
  curve that never overshoots a peak or dips below zero; `'linear'` for straight segments). Never
  use natural/basis/cardinal curves: they can draw counts below 0 or above the real maximum.
- **`BarChart`** — `data: { label, value, color? }[]`, `height`, `categorical`, `horizontal`,
  `format`, `valueLabel` (what a bar counts; tooltip reads "SALES / Conversations: 25"; without it
  the bare number), `ariaLabel`.
- **`DonutChart`** — `data` (same shape), `size` (160), `thickness` (22), `centerLabel`
  ("Total"), `centerValue`, `legend` (default on), `format`, `ariaLabel`.
- **`CATEGORICAL`** — green, indigo, amber, rose, emerald (max 5 series; one series is green).
- **`ChartTooltip`** (`format`, `labelFormat`, `named` to show the series name for one series),
  **`ChartLegend`** (`items: { label, color }[]`) — for custom recharts.
Per-category data: pass `color: categoryColor(code)` on each datum. Always give `ariaLabel`.

Recharts 2 finds its children (axes, grid, tooltip, series, `Cell`) by type among the chart's
**direct** children only. Never wrap them in a Fragment (`cond ? <><XAxis/><YAxis/></> : …`) or a
custom wrapper component: the chart then draws bars with no axes and the tooltip title falls back
to the row index ("0"). Use one `{cond && <XAxis/>}` expression per child, or a keyed array.

## Plain helpers (no React; Node tests import them with the `.ts` extension)

`src/ui/category.ts`:
- `CATEGORY_CODES`, type `CategoryCode`: the built-in six, for their colours only. The real list is data: `useCategories()` (`src/use-categories.ts`) with `categoryLabel` / `selectableCodes` from `src/categories.ts`; inside Category routing, `policy.categories.definitions`.
- `CATEGORY_TONE` (SALES sales, HR commit, SUPPLIER amber, JOB emerald, EXIM advance, OTHERS
  neutral) and `categoryTone(code)` → `PillTone` (`neutral` for null/unknown).
- `CATEGORY_COLOR` and `categoryColor(code)` → CSS var for charts (OTHERS grey for unknown).

`src/ui/format.ts` (local time zone; every helper takes ISO string | epoch ms | Date):
- `formatClock` "13:15" · `formatDate` "2026-10-23" · `formatDateTime` "2026-10-23 13:15" ·
  `formatRecent(value, now?)` "13:15" today else "2026-10-21" (list columns; pair with
  `formatDateTime` in a `title`). `NO_DATE` = "—" for null/unparseable. Type `DateInput`.
- Not for file names (exports/downloads keep their own naming).

## Outside components.tsx

- `src/shell.tsx`: **`useFullBleed()`** (page goes edge to edge under the top bar; content area is
  `calc(100vh - 56px)`), **`pageTitle(pathname)`** (top-bar title from `NAV_GROUPS` /
  `EXTRA_TITLES` — add a new route there, not an `<h1>`).
- `src/theme.tsx`: **`useTheme()`** → `{ theme, setTheme, toggleTheme }`, **`ThemeToggle`**
  (`size`, `className`), `ThemeProvider`. Theme = `data-theme` on `<html>`, stored in
  localStorage under `integra_theme` with try/catch.
- `src/toast.tsx`: **`useToast()`** → `toast({ tone?: 'success' | 'error' | 'info', title, body?,
  action?: { label, run } })`. Every saved change ends in a toast (or an inline Alert).
- `src/lib.ts`: **`cn()`** (clsx + tailwind-merge taught the INTEC font-size/shadow/radius names —
  extend its `classGroups` when you add such a theme key), `api`, `ApiError` (`status`, `body`),
  `download`.
- `src/auth.tsx`: **`useAuth()`** → `{ user, loading, login, logout }`; `user.role` is
  `SUPER_ADMIN` · `RULE_EDITOR` · `KNOWLEDGE_EDITOR` · `ANALYST` · `VIEWER`.

## Department scope (`src/departments.ts`, Node-tested)

An account may be limited to departments (`user.departments`; empty = every department; a super
admin is never limited). The server filters the data; the dashboard only says so. Use
`isLimited(user)`, `limitOf(user)`, `scopeLabel(user)` ("All departments" / "SALES, EXIM"),
`inScope(user)` (tail for empty-state titles: `No conversations yet${inScope(user)}`),
`departmentPhrase(list)`, `canSeeModelUsage(user)`, `writableKnowledgeDepartments`,
`canWriteKnowledgeDocument`. Never read `user.departments` directly. Settings → Users
(`pages/settings/users-card.tsx`, `user-dialogs.tsx`, rules in `admin-users.ts`) is super admin only.

## Page-level shared parts (reuse inside their area; promote before reusing elsewhere)

- `pages/inbox/bubble.tsx`: `Bubble`, `BubbleText`, `MessageNotes`, `Note`, `DayDivider`, `SessionNote`, shared by the inbox and the
  Playground; `thread-layout.ts` decides where names and day lines go
  A thread shows what was said, one quiet line where a category is new or something was forwarded, and red
  only when a person has to act. Everything else goes behind `DetailsButton` (`thread-pane.tsx`); `Ticks`
  marks sent / delivered / read. Do not add notes under every bubble.
- `pages/inbox/parts.tsx`: `PanelSection`, `Facts` / `Fact`
  (96px label grid).
- `pages/inbox/takeover.ts` (Node-tested): role and status rules for Take over, composer key and
  length rules, the 24-hour window check, agent reply state, `newClientMessageId`. Used by
  `take-over.tsx` (`useTakeOver`, the confirm dialog) and `reply-composer.tsx` (`useAgentReplies`,
  `ReplyComposer`).
- `pages/rules/rules-shared.tsx`: `MasterDetail` / `MasterItem` (list + detail), `PaneCaption`,
  `SubHeading`, `Placeholder`, `ReplyBubble`, `Problem`, phrase/example editors.
- `pages/inbox/manual-label.ts` (Node-tested): manual labels (2026-11-04), super admin only —
  `canLabelMessages`, `canCorrect`, the "Correct label" form rules (`initialLabelForm`,
  `labelFormProblems`, `labelPayload`, `OTHERS_REASON_CHOICES`) and the marker wording
  (`labelledBy`, `aiSaid` "AI said OTHERS / unclear", `correctionStatusLabel`). Used by
  `label-dialog.tsx` (`CorrectLabelDialog`, opened from the category pill of a customer message in
  `thread-pane.tsx`) and `parts.tsx` `ManualLabelMarker` (next to ClarifiedMarker).
- `pages/label-corrections.ts` (Node-tested) + `pages/label-corrections-page.tsx`: the super-admin
  "Label corrections" queue (status Segmented with counts, "Show replaced and undone" Toggle, rows
  with outline Approve / Reject / Disable / Re-enable, Pager). `reviewActions`, `statusTabs`,
  `notUsedReason`, `correctionLink` (the thread's "Used 2 labelled examples" links). Nav items may
  carry `roles` in `shell.tsx` to hide them from other roles.
- `pages/label-evaluation.ts` (Node-tested) + `pages/label-evaluation-panel.tsx`: the Evaluation tab of
  Label corrections (`Tabs` Review / Evaluation in `?tab=`): start card with a cost `ConfirmDialog`,
  progress bar while a run is active (polling), runs `DataTable`, StatTiles, per-category table,
  confusion pairs, still-wrong and changed lists. `formatShare`, `formatDelta`, `estimateLines`, `policyLabel`.
- `pages/label-suggestions.ts` (Node-tested) + `pages/label-suggestions-panel.tsx`: the Suggestions tab
  (one Card per AI -> human pair; editable example texts with a Toggle each, why / test Textareas,
  outline Draft wording and Preview, commit Add to draft policy enabled only after a valid preview).
- `pages/conversation-thread.ts`: `categoryTone`, `formatTime`, `shortTime` are compatibility
  wrappers over the foundation helpers; new code imports `categoryTone` / `formatDateTime` /
  `formatRecent` from components (or `ui/*.ts` in Node-tested modules).
- `pages/model-usage.ts` (Node-tested): llm_calls shapes, `purposeLabel`, `formatTokens`,
  `compactTokens`, `formatLatency`, `shortModelName`, `dailyTokenSeries`, `placeModelCalls` (which
  customer message a group of calls belongs to), `callTotals`, `callSummary`. Used by
  `pages/reporting-model-usage.tsx` (Reporting "Model usage" card) and `pages/inbox/model-calls.tsx`:
  `useConversationModelCalls` (one request per conversation, refreshed with the thread),
  `ModelUsageToggle` + `ModelUsagePanel` (under each customer message in `thread-pane.tsx`; the
  toggle uses the `group/message` hover / focus-within group and `[@media(hover:none)]`), and
  `ModelUsageSummary` (the one-line total in the context panel).

## Use this, not that

| Need | Use | Not |
|---|---|---|
| Navigation styled as a button | `ButtonLink` | `<Link className="…button classes…">` |
| Refresh / save in flight | `Button loading` / `IconButton loading` | a spinning icon passed as a child |
| Row "more" menu | `DropdownMenu` | a local absolutely-positioned menu |
| Dimmed / highlighted row | `DataTable rowClassName` | wrapping rows or mapping your own `<tr>` |
| Category pill or chart colour | `categoryTone` / `categoryColor` | a local `{ SALES: … }` map |
| Any date or time | `formatClock` / `formatDate` / `formatDateTime` / `formatRecent` | `toLocale*String`, `Intl`, hand-built strings |
| Confirmation before a destructive or irreversible step | `ConfirmDialog` | `window.confirm` |
| Form in a dialog | `Dialog` + `footer` with `<Button type="submit" form="…">` | `Modal` |
| Save feedback | `useToast()` or `Alert tone="success"` | silent success |
| Empty list | `Empty` that says what the screen is for | "No data" |
| Role restriction notice | `Locked` | a disabled control with no reason |
| A file somebody sent | `FileCard` (icon alone: `FileIcon` with `fileKind`) | a paperclip chip |
| Pills | `StatusPill` | `Badge` (legacy), hand-made rounded spans |
| Secondary text | `text-muted` / `text-small text-muted` | `opacity-*` on ink text |
| Amber as text | `text-status-amber-text` | `text-status-amber` (3.19:1 on white) |
