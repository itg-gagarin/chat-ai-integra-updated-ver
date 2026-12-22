# INTEC Design System

A general-purpose UI foundation for **INTEC / Integra Group** (`itg`) internal products — dense, data-heavy back-office tools (orders, approvals, inventory, finance) read on office monitors by people comparing many rows.

> **North star.** Colour is spent, not spread. One green marks advancing work, one indigo marks saving inside a card; everything else that is coloured is a *state* or an *ownership*. Depth comes from a 1px line, not a shadow. Surfaces are dense because the job is comparison.

## Sources
- GitHub: **https://github.com/itg-gagarin/intec-design-system** (branch `main`) — `GLOBAL-DESIGN.md` (written source of truth), `GLOBAL DESIGN TOKEN JSON FILE.json` (Tokens Studio format, core/light/dark sets), `README.md` (icons + fonts setup). Copies of the first two live at the project root. Explore the repo for any later additions before building.
- No Figma file, product codebase, screenshots, slide decks or logo were provided.

## Index
- `styles.css` — entry point (imports only) → `tokens/fonts.css`, `colors.css`, `typography.css`, `spacing.css`, `shape.css`, `base.css`
- `fonts/` — Inter 400/500/600/700, IBM Plex Mono 400–600 (latin woff2, from Google Fonts)
- `guidelines/` — foundation specimen cards (Colors, Type, Spacing, Shape, Brand)
- `components/` — React primitives (below) + one card per folder
- `ui_kits/workspace/` — click-through back-office workspace (dashboard, orders list, order detail)
- `GLOBAL-DESIGN.md`, `GLOBAL DESIGN TOKEN JSON FILE.json` — upstream source copies
- `SKILL.md`, `github.md`, `thumbnail.html`

## Components
- **actions/** — `Button` (advance · commit · secondary · outline · destructive), `IconButton`
- **forms/** — `Field`, `Input`, `Select`, `Checkbox`, `Radio`, `Toggle`, `Segmented`
- **status/** — `StatusPill`, `CountBadge`
- **surfaces/** — `Card` (ownership spine), `StatTile`, `Dialog`, `Tooltip`
- **data/** — `DataTable` (frozen header, pagination 10/20/50)
- **charts/** — `BarChart`, `LineChart`, `DonutChart`, `Sparkline`, `ProgressRing` (helpers `ChartTip`, `CATEGORICAL`)
- **icons/** — `Icon`

### Intentional additions
- `Icon` — wrapper so every glyph comes from Lucide (the spec's single icon source) and inherits `currentColor`.
- `IconButton` — the spec names "icon buttons" (radius-xs) but defines no separate API.
- `Field` — shared label/hint/error wrapper behind Input and Select.
- `Segmented` (time-range switch) and `DonutChart` — added in the sleek/minimal revision, following the user's visual reference.
- `Tooltip`, `Dialog` — the spec defines their treatment (ink tooltip, shadow-floating, radius-lg modal) but not a component spec; values follow those rules.
- Status-pill bg/text/border triples are **derived** (`color-mix` of the status hue at 10% / 30% / 72%-with-ink) — the spec says "a triple per state" without giving values.

## Content fundamentals
The source has no product copy, so this is inferred from the spec's own voice and rules:
- **Plain, operational, imperative.** Labels name the action on the object: "Submit for approval", "Approve order", "Save", "Refuse order", "Export". No marketing tone, no exclamation marks.
- **Sentence case everywhere** — buttons, titles, menu items, column headers, field labels. No uppercase labels.
- **Second person, sparingly** ("Clear the filter to see all 43 orders"). The product doesn't say "I"/"we".
- **Empty states say what the screen is for** — not "No data" but "No orders match these filters. Clear the search or status filter to see all 43 orders."
- **Statuses are short nouns/participles**: Draft, Waiting approval, Approved, Delivered, Overdue, Refused.
- **Numbers are exact and use tabular figures**: `SO-2026-00142`, `2026-10-24`, `Rp 48.300.000`, `1,240`. ISO dates in tables.
- **No emoji.** Ever.

## Visual foundations
**Revision (Oct 2026): sleek & minimal.** At the user's request the system was tightened toward a quiet, modern SaaS-dashboard look (single sans family, small type, soft pills, neutral active states, generous whitespace). Colours are unchanged from the source; type, sizing and component treatments diverge from `GLOBAL-DESIGN.md` where noted.

- **Colour** — unchanged. Signal green `#8DC63F` = the one advance action per screen (text on it is always green-ink `#062c12`). Commit indigo `#4f46e5` = saving inside a card. Rose `#e11d48` = ownership/differentiator. Amber waiting / emerald done / red overdue. Everything else slate. Colour appears in small doses: a 3px accent rule on stat tiles, a status dot, a tinted icon square.
- **Ground** — page `#f7f8fa`, never white; cards, sidebar and topbar are white sheets on it. Neutral fills use `--surface-subtle` (`#f1f5f9`) for active nav, selected segment, hover on ghost controls.
- **Type** — **Inter only** (cv11 single-storey a), IBM Plex Mono reserved for raw codes in inputs. Scale 32/24/20/16/14/13/12/11; body 13px; headings 600 with −0.01/−0.02em tracking; nothing bolder than 600 except the wordmark. Numbers use `tabular-nums` so columns align (the Comparison Rule) without a mono face. Labels and table headers: 12px / 500, muted, sentence case.
- **Spacing** — 8px base + 4px half-step; card 16, gap between cards 16, page 24. Controls 32px, inputs 36px, table rows 40px.
- **Corners** — 6px controls; 8px inner panels / reminder rows; **12px cards**; pills only for states/counts/avatars/toggles.
- **Borders** — 1px hairline `#e2e8f0` everywhere; nested panels inside cards also use a hairline (no fills). The 3px ownership spine remains available on cards but is used sparingly.
- **Elevation** — flat. Shadows only for floating layers: `shadow-menu`, `shadow-floating`.
- **Cards** — white, hairline, 12px radius, no shadow. Header = muted 16px Lucide icon + 14px/600 title + optional 12px muted subtitle, actions right (compact search, ghost "See all", Segmented).
- **Stat tiles** — 12px muted label led by a 3×12px accent rule, 24px/600 ink value, soft delta pill ("+12% last month").
- **Pills** — 20px tall, 11px/500, soft 10% tint, no visible border, optional 5px dot.
- **Backgrounds** — no images, gradients or textures.
- **Hover** — fills, not opacity: row hover `#f8fafc`; ghost → `--surface-subtle`; advance → `#7AB034`; commit → `#4338ca`.
- **Focus / disabled** — focus is a soft 3px green halo (35% on buttons, 22% on inputs) with a green border on fields. Disabled = 50% opacity.
- **Motion** — 120ms colour/position transitions only.
- **Transparency** — dialog scrim, 12% chart area fill, 10% tint backgrounds.
- **Charts** — single series green; categorical (max 5) green, indigo, amber, rose, emerald; donut segments separated by a 2px gap; gridlines `#eef2f7`; ink tooltip.
- **Tables** — frozen header, sentence-case muted headers, 40px rows, tabular figures, footer with rows-per-page (10/20/50) and Previous / page / Next.
- **Dark mode** — `[data-theme="dark"]` swaps values under identical names.

## Iconography
- **Lucide** is the single icon source (24px grid, ~2px stroke, outline style). The `Icon` component loads glyphs from `https://unpkg.com/lucide-static@0.469.0/icons/<name>.svg` as a CSS mask so they take `currentColor`. No icons are copied locally; nothing was in the repo to copy.
- Sizes: 15px in buttons/inputs, 16px in nav and card headers, 17px in tinted icon squares; icon-to-label gap 8–12px. Icons are always muted slate unless they mark a state.
- No icon font, no PNG icons, no emoji, no unicode-glyph icons.

## Brand mark
The source contains **no logo**. Wherever a mark would go, set "INTEC" in Inter 700, ink, −0.02em, plain. Do not draw one.
