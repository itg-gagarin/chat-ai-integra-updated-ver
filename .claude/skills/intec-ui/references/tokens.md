# Tokens and class vocabulary

Source of truth: `apps/web/src/index.css` (CSS variables, light on `:root`, dark on
`[data-theme="dark"]`) and `apps/web/tailwind.config.ts` (Tailwind names for those variables).
Every Tailwind colour below is a CSS variable, so it follows the theme with no `dark:` variant.
Opacity modifiers work (`bg-status-emerald/15`, `border-status-amber/30`) via `color-mix()`.

## Colour classes (`tailwind.config.ts` → `colors`)

| Tailwind name | Variable | Use |
|---|---|---|
| `page` | `--surface-page` | page ground (`bg-page`); never white |
| `card` | `--surface-card` | cards, sidebar, top bar, inputs, sticky cells (`bg-card`) |
| `subtle` | `--surface-subtle` | active nav item, selected segment, ghost hover, avatar, chips |
| `hover` | `--surface-hover` | row hover, selected row/item |
| `tint`, `tint-strong` | `--surface-tint(-strong)` | green tint (secondary button, highlighted row) |
| `ink` | `--text-default` | main text (`text-ink`); also the tooltip surface (`bg-ink`) |
| `muted` | `--text-muted` | secondary text, labels, icons |
| `on-tint` | `--text-on-tint` | text on a green tint |
| `on-ink` | `--text-on-ink` | text on `bg-ink` (tooltips) |
| `hairline`, `hairline-strong` | `--border-default`, `--border-strong` | 1px lines; strong for the selected card, dashed drop zones, toggle off |
| `grid` | `--chart-grid` | chart gridlines |
| `advance`, `advance-hover`, `advance-ink` | `--brand-advance(-hover)`, `--on-color-advance` | the one green action; focus border |
| `commit`, `commit-hover`, `commit-ink` | `--brand-commit(-hover)`, `--on-color-commit` | indigo save; `text-commit` for a text action |
| `sales` | `--brand-sales` | rose, ownership (SALES) |
| `status-amber`, `status-emerald`, `status-red` | `--status-*` | state hues for dots, icons, borders, fills, red error text |
| `status-amber-text` | `--status-amber-text` | amber **text** (AA-safe); plain amber is never text |

Never put signal green on text (`text-advance` is about 2:1 on white): green text on a tint is
`text-on-tint`. Never use Tailwind palette colours (`text-red-500`, `bg-white`, `text-slate-500`)
or `dark:` variants.

Arbitrary values are fine only when they wrap a token: `bg-[var(--overlay)]`,
`text-[var(--on-color-red)]`, `shadow-[inset_3px_0_0_var(--brand-advance)]` (selected row edge),
`[&>td]:bg-hover`. Inline `style` uses `var(--…)` too (chart colours, `toneStyle`).

Useful variables for inline styles: `--brand-advance`, `--brand-commit`, `--brand-sales`,
`--status-amber|emerald|red`, `--on-color-*` (text on a solid hue), `--surface-*`, `--text-*`,
`--border-default|strong`, `--chart-grid`, `--overlay` (dialog/drawer scrim), `--slate-400`
(OTHERS chart grey), `--white` (things white in both themes, e.g. the toggle knob).
`--avatar-1` to `--avatar-8` with `--avatar-ink`: the circles behind initials, used only by `Avatar`.

## Typography

Font: Inter everywhere (`font-sans`, `font-display`); IBM Plex Mono only for raw codes
(`font-mono`, usually `font-mono text-[12px] font-medium`). Body is 13px.

| Class | Size / line / weight | Use |
|---|---|---|
| `text-display` | 32 / 1.2 / 600, −0.02em | rarely |
| `text-h1` | 24 / 1.3 / 600, −0.01em | rarely (no page h1s) |
| `text-h2` | 20 / 1.3 / 600 | login heading |
| `text-h3` | 16 / 1.4 / 600 | top-bar title, dialog title, big decision values |
| `text-h4` | 14 / 1.4 / 600 | card title, empty-state title |
| `text-body` | 13 / 1.5 | default text, buttons md |
| `text-small` | 12 / 1.5 | secondary lines, hints, subtitles, table toolbars |
| `text-label` | 12 / 1.4 / 500 | field labels, stat labels (add `text-muted`) |
| `text-caption` | 11 / 1.5 | timestamps in lists, fine print |
| `text-stat` | 24 / 1.2 / 600, −0.02em | StatTile value |

Weights: 400, 500 (`font-medium`), 600 (`font-semibold`). Nothing bolder except the "AI ITG"
wordmark (`font-bold`). No `uppercase`. Numbers: `tabular-nums` (already on in `.field`,
`.data-table` cells, StatTile, CountBadge, Pager).

Global type helper classes also exist in index.css: `t-display`, `t-h1`, `t-h2`, `t-h3`, `t-h4`,
`t-body`, `t-small`, `t-caption`, `t-label`, `t-numeric`, `t-code`. Prefer the Tailwind sizes.

## Shape, depth, spacing, motion

- Radius: `rounded-xs` 4 · `rounded-sm` 6 (controls, buttons, nav items) · `rounded-md` 8 (inner
  panels, reminder rows, alerts, menus) · `rounded-lg` 12 (cards, dialogs) · `rounded-xl` 16 ·
  `rounded-pill` (pills, counts, avatars, toggles, chips). Aliases `rounded-control` (= sm),
  `rounded-card` (= lg).
- Depth: `border border-hairline` everywhere; nested panels inside a card are
  `rounded-md border border-hairline` (no fill). Shadows only for floating layers:
  `shadow-menu` (dropdown menu), `shadow-floating` (dialog, toast, tooltip, mobile drawer).
  Focus: `focus-visible:shadow-focus focus-visible:outline-none` (green halo; inputs use
  `shadow-focus-input` + `border-advance`). A global `:focus-visible` rule already covers links,
  buttons, tabs and switches.
- Spacing (8px base, 4px half-step): card padding 20, gap between cards 24 (`gap-6`), page padding
  24 (`p-4 sm:p-6`, set by the shell). Sizes: `h-control` 32, `h-input` 36, `h-row` 40,
  `topbar` 56 (`top-14` for things that stick under it), `w-sidebar` 228.
- Motion: `transition-colors duration-fast ease-standard` (120ms). Colour/position only.
- Disabled = 50% opacity (built into the components).

## Global CSS classes (`index.css` `@layer components`)

| Class | What it is |
|---|---|
| `field` (+ `select.field` / `field-select`) | the INTEC input look; prefer `Input` / `Select` / `Textarea` |
| `data-table`, `data-table-44`, `data-table-48` | the standard table look for a hand-built `<table>` |
| `scrollbar` | thin themed scrollbar on any scroller |
| `panel` | card sheet (old name); prefer `Card` or `rounded-lg border border-hairline bg-card` |
| `muted` | muted text (old name); prefer `text-muted` |
| `eyebrow` | 12px / 500 muted label (old name, no longer uppercase); prefer `text-label text-muted` |
| `t-*` | type helpers listed above |
| `desktop-only` | hidden at ≤ 900px |

`body.drawer-open` is shell-internal (scroll lock for the mobile drawer).

## Deliberate deviations from INTEC (WCAG AA 4.5:1 for text; user decisions, 2026-10-23)

These are commented in `index.css` / `src/ui/status.tsx`. Keep them; do not "restore" the INTEC
values.

| Token | INTEC value | App value | Why |
|---|---|---|---|
| `--itg-ink-muted` → `--text-muted` (light) | `#64748b` | `#5f6e86` | 4.48 on page ground and ≈4.3 on subtle; now ≥ 4.72 on every light surface |
| `--status-amber-text` (new) | — | `#b45309` light, `#f59e0b` dark | `#d97706` amber text is 3.19:1 on white; this is 5.02 on white, 4.58 on subtle |
| Amber pill text share (`TEXT_HUE_SHARE`) | 78% hue | 70% hue | 78% amber on its own tint is 4.4:1; 70% gives 5.1 |
| `--brand-commit` (dark) | `#6366f1` | `#6164f1` | white button text 4.56:1 instead of 4.47 |

Known and accepted: indigo link text in the dark theme is about 3.8:1 (unchanged since before the
redesign). Do not add new text in a hue that has not been contrast-checked in both themes.

## Theme mechanics

`src/theme.tsx` sets `data-theme` on `<html>` before React renders (no flash), default light,
stored in localStorage `integra_theme` (try/catch). The `<meta name="theme-color">` hex in
`theme.tsx` is the one allowed hex outside `index.css`. Adding a variable means adding it under
`:root` **and** `[data-theme="dark"]` (if the value differs), and a Tailwind name in
`tailwind.config.ts` if classes need it.
