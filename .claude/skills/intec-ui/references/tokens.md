# Tokens and class vocabulary

Source of truth: `apps/web/src/index.css` (CSS variables, light on `:root`, dark on
`[data-theme="dark"]`) and `apps/web/tailwind.config.ts` (Tailwind names for those variables).
Every Tailwind colour below is a CSS variable, so it follows the theme with no `dark:` variant.
Opacity modifiers work (`bg-status-emerald/15`, `border-status-amber/30`) via `color-mix()`.

## Colour classes (`tailwind.config.ts` → `colors`)

| Tailwind name | Variable | Use |
|---|---|---|
| `page` | `--surface-page` | page ground and top bar (`bg-page`), white in light |
| `sidebar` | `--surface-sidebar` | the navigation rail |
| `popover` | `--surface-popover` | menus, dialogs, toasts, selects |
| `card` | `--surface-card` | cards, inputs, sticky cells (`bg-card`) |
| `subtle` | `--surface-subtle` | active nav item, selected segment, ghost hover, avatar, chips |
| `hover` | `--surface-hover` | row hover; a selected row is `subtle` |
| `tint`, `tint-strong` | `--surface-tint(-strong)` | light green, a colleague's chat bubble |
| `ink` | `--text-default` | main text (`text-ink`); also the tooltip surface (`bg-ink`) |
| `muted` | `--text-muted` | secondary text, labels, icons |
| `on-tint` | `--text-on-tint` | text on a green tint |
| `on-ink` | `--text-on-ink` | text on `bg-ink` (tooltips) |
| `hairline`, `hairline-strong` | `--border-default`, `--border-strong` | 1px lines; strong for the selected card, dashed drop zones, toggle off |
| `grid` | `--chart-grid` | chart gridlines |
| `advance`, `advance-hover`, `advance-ink` | `--brand-advance(-hover)`, `--on-color-advance` | brand green, for a state only |
| `commit`, `commit-hover`, `commit-ink` | `--brand-commit(-hover)`, `--on-color-commit` | blue, for a state only (in progress) |
| `primary`, `primary-hover`, `primary-ink` | `--primary(-hover)`, `--primary-ink` | the filled button: ink in light, near-white in dark |
| `status-amber`, `status-emerald`, `status-red` | `--status-*` | state hues for dots, icons, borders, fills, red error text |
| `status-amber-text` | `--status-amber-text` | amber **text** (AA-safe); plain amber is never text |

Never put signal green on text (`text-advance` is about 2:1 on white): green text on a tint is
`text-on-tint`. Never use Tailwind palette colours (`text-red-500`, `bg-white`, `text-slate-500`)
or `dark:` variants.

Arbitrary values are fine only when they wrap a token: `bg-[var(--overlay)]`,
`text-[var(--on-color-red)]`,
`[&>td]:bg-hover`. Inline `style` uses `var(--…)` too (chart colours).

Useful variables for inline styles: `--brand-advance`, `--brand-commit`, `--brand-sales`,
`--status-amber|emerald|red`, `--on-color-*` (text on a solid hue), `--surface-*`, `--text-*`,
`--border-default|strong`, `--chart-grid`, `--overlay` (dialog/drawer scrim), `--slate-400`
(OTHERS chart grey), `--white` (things white in both themes, e.g. the toggle knob).
`--avatar-1` to `--avatar-8` with `--avatar-ink`: the circles behind initials, used only by `Avatar`.

## Typography

Fonts: Plus Jakarta Sans (`font-display`) and Helvetica (`font-sans`: the real one on Apple devices, the bundled free TeX Gyre Heros elsewhere; never bundle Helvetica itself, it is licensed; 500 looks like 400, so use 600 where weight carries meaning); IBM Plex Mono only for raw codes
(`font-mono`, usually `font-mono text-[12px] font-medium`). Body is 13px.

| Class | Size / line / weight | Use |
|---|---|---|
| `text-display` | 32 / 1.2 / 600, −0.02em | rarely |
| `text-h1` | 24 / 1.3 / 600, −0.01em | login heading (no page h1s) |
| `text-h2` | 20 / 1.3 / 600 | page-level message |
| `text-h3` | 16 / 1.4 / 600 | top-bar title, dialog title, big decision values |
| `text-h4` | 14 / 1.4 / 600 | card title, empty-state title |
| `text-body` | 13 / 1.5 | default text, buttons md |
| `text-small` | 12 / 1.5 | secondary lines, hints, subtitles, table toolbars |
| `text-label` | 12 / 1.4 / 500 | field labels, stat labels (add `text-muted`) |
| `text-caption` | 11 / 1.5 | timestamps in lists, fine print |
| `text-stat` | 24 / 1.2 / 600, −0.02em | StatTile value |

Weights: 400, 500 (`font-medium`), 600 (`font-semibold`). Nothing bolder except the "ITG-Assistant"
wordmark (`font-bold`). No `uppercase`. Numbers: `tabular-nums` (already on in `.field`,
`.data-table` cells, StatTile, CountBadge, Pager).

Global type helper classes also exist in index.css: `t-display`, `t-h1`, `t-h2`, `t-h3`, `t-h4`,
`t-body`, `t-small`, `t-caption`, `t-label`, `t-numeric`, `t-code`. Prefer the Tailwind sizes.

## Shape, depth, spacing, motion

- Radius: `rounded-xs` 4 · `rounded-sm` 6 (controls, buttons, nav items) · `rounded-md` 8 (inner
  panels, reminder rows, alerts, menus) · `rounded-lg` 8 (cards, dialogs) · `rounded-xl` 16 ·
  `rounded-pill` (pills, counts, avatars, toggles, chips). Aliases `rounded-control` (= sm),
  `rounded-card` (= lg).
- Depth: `border border-hairline` everywhere; nested panels inside a card are
  `rounded-md border border-hairline` (no fill). Shadows only for floating layers:
  `shadow-menu` (dropdown menu), `shadow-floating` (dialog, toast, tooltip, bottom sheet).
  Focus: `focus-visible:shadow-focus focus-visible:outline-none` (a green ring). A global `:focus-visible` rule already covers links,
  buttons, tabs and switches.
- Spacing (8px base, 4px half-step): card padding 20, gap between cards 24 (`gap-6`), page padding
  24 (`p-4 sm:p-6`, set by the shell). Sizes: `h-control` 32, `h-input` 36, `h-row` 40,
  `topbar` 56 (`top-14` for things that stick under it), `w-sidebar` 228.
- Motion: `transition-colors duration-fast ease-standard` (120ms). Colour/position only.
- Disabled = sand fill with a readable muted label (built into the components).

## Global CSS classes (`index.css` `@layer components`)

| Class | What it is |
|---|---|
| `field` (+ `select.field` / `field-select`) | the input look; prefer `Input` / `Select` / `Textarea` |
| `data-table`, `data-table-44`, `data-table-48` | the standard table look for a hand-built `<table>` |
| `scrollbar` | thin themed scrollbar on any scroller |
| `panel` | card sheet (old name); prefer `Card` or `rounded-lg border border-hairline bg-card` |
| `muted` | muted text (old name); prefer `text-muted` |
| `eyebrow` | 12px / 500 muted label (old name, no longer uppercase); prefer `text-label text-muted` |
| `t-*` | type helpers listed above |
| `desktop-only` | hidden at ≤ 900px |

`:root.immersive`, `--topbar` and `--bottombar` belong to the shell (phone layout); `.page-fill` is the height between the bars.

## Chart colours

`--chart-1..5` (green, blue, amber, magenta, violet), with their own values per theme. They were chosen
with a palette validator: lightness band, chroma, colour-blind separation of neighbours, and 3:1 against
the card. Light amber is below 3:1, so a chart with a third series also needs its table or labels. Use
them in order, never for a state, and never recolour a series because of its rank. Checked against the
card surfaces in `index.css`; check again when either changes.

`--photo-ink`, `--photo-muted`, `--photo-accent` and `--photo-fade` are the same in both themes: the words on
the sign-in picture (`src/assets/login.webp`) and the fade under them.

## Theme mechanics

`src/theme.tsx` sets `data-theme` on `<html>` before React renders (no flash), default light,
stored in localStorage `integra_theme` (try/catch). The `<meta name="theme-color">` hex in
`theme.tsx` is the one allowed hex outside `index.css`. Adding a variable means adding it under
`:root` **and** `[data-theme="dark"]` (if the value differs), and a Tailwind name in
`tailwind.config.ts` if classes need it.

## Green and brown (2026-12-24)

`bg-tint` / `bg-tint-strong` with `text-on-tint` = chosen or ours (nav, tabs, rows, assistant bubble).
`bg-brown` / `bg-brown-strong` with `text-on-brown` = second to it (secondary button, hovered nav, colleague bubble).
`primary` = the filled button and a switch that is on. `--cat-*` = the category pastels, only through
`ui/category.ts`. `softStyle(hue)` = pastel fill, line and readable words from one colour (pills, alerts, toasts).
All text pairs are 4.5:1 or more in both themes; measure again after changing a token.
