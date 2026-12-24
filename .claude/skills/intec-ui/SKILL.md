---
name: intec-ui
description: Design-system rules for the ITG-Assistant web dashboard in apps/web. Use this skill whenever you create, change, restyle or review anything under apps/web, such as a page, card, component, dialog, form, table, chart, toolbar, empty state, colour, icon, date display or a single line of UI copy, even when the change looks too small to need it. Also use it when a request mentions the dashboard, console, frontend, a React page, Tailwind classes, the light or dark theme, or a screen by name (Overview, Conversations or inbox, Reporting, Playground, Category routing, Knowledge base, Settings, login). It gives the foundation components and tokens to use, the page patterns, the banned patterns and the checks to run before merging. Do not use it for backend-only work (apps/api, apps/worker, rule YAML, migrations, Docker) that leaves apps/web untouched.
---

# UI for apps/web

The dashboard uses shadcn-style components on Radix (`radix-ui`), in pastel green and brown on warm paper with one filled green button,
light and dark. It replaced the slate and signal-green INTEC look (December 2026); where an INTEC
document disagrees, it is out of date. Every change to `apps/web` must look like part of this system. The code is the source of truth:
`apps/web/src/ui/*`, `src/components.tsx`, `src/index.css`, `tailwind.config.ts`, `src/shell.tsx`,
`src/theme.tsx`. Where the redesign docs (`docs/UI-REDESIGN-PLAN.md` §5a, the INTEC README in
`ui-reference/_ds/`) disagree with the code, follow the code.

Reference files (read the one you need):
- `references/components.md` — every foundation component and helper, its key props, and a
  "use this, not that" table. Read before building any UI.
- `references/tokens.md` — Tailwind colour/type/radius/shadow names, the global CSS classes,
  the chart palette, theme mechanics.
- `references/patterns.md` — code sketches from the real pages: page body, stat row, cards,
  server-paged table with URL state, Segmented filters, full-bleed, settings tabs, dialogs,
  empty/loading/error, alerts, row menus, toasts, responsive rules, mockup map.
- `scripts/check-ui.sh` — read-only grep for banned patterns.

## Workflow

1. Find the closest existing page in `references/patterns.md` and copy its structure.
2. Build from `components.tsx` exports and token classes only. Need something missing? See
   "Extending the foundation" below.
3. Write copy by the rules below.
4. Run the checklist at the end, including `check-ui.sh`, and look at the screen in both themes.

## Non-negotiable rules (and why)

1. **Tokens only.** Colours come from token classes (`bg-card`, `text-muted`, `border-hairline`,
   `bg-advance`, `text-status-red`, …) or `var(--token)` in inline styles. No raw hex, no
   Tailwind palette colours (`text-red-500`, `bg-white`, `text-slate-400`), no arbitrary colours
   (`bg-[#…]`), no `dark:` variants, none of the old dark classes (`text-white`, `text-slate-*`,
   `border-white/…`, `bg-white/…`, `text-cyan-*`, `glass`, `gradient-text`). *Why:* every token
   is a CSS variable swapped under `[data-theme="dark"]`; anything else breaks one of the themes
   and drifts from the rest. Hex lives only in `index.css` (plus the `theme-color` meta in `theme.tsx`).
2. **Both themes must work.** Check every new screen in light and dark (toggle in the sidebar
   footer). *Why:* the app ships both; dark is not an afterthought.
3. **Colour means state, nothing else.** Red, amber and green mark a state, as a dot beside ink text
   (`StatusPill`). Categories, icons and cards have no colour of their own; charts use `--chart-1..5`.
   One filled green button (`advance` or `commit`, the same look) per screen or dialog; everything else
   is `outline` or `ghost`; `destructive` only for the confirm of a delete/close. *Why:* when colour
   is rare, the red dot is seen.
   Not allowed, because they are what makes a dashboard look generated: tinted icon squares, an icon
   on every card title, coloured top or side edges, gradients, a grid of separate stat cards (use
   `StatRow`), pills in many colours, smoothed chart curves, a caption that repeats the title.
4. **Hairline, not shadow.** Cards, panels and nested boxes use `border border-hairline`; nested
   panels are `rounded-md border border-hairline` with no fill. Shadows only on floating layers:
   `shadow-menu`, `shadow-floating`. *Why:* depth from a 1px line keeps dense screens calm.
5. **Type scale** (Plus Jakarta Sans for titles, buttons, tabs, navigation and labels, `font-display`; Public Sans for text and figures). `text-body` (13px) by default; `text-small` 12, `text-label` 12/500,
   `text-caption` 11, `text-h4` 14 card titles, `text-h3` 16 dialog/top-bar titles, `text-stat`
   24. Weights 400/500/600 only (700 is the "ITG-Assistant" wordmark). No `uppercase`; labels and headers
   are sentence case, 12px, muted. Text that clips (`truncate`, `overflow-hidden`, `line-clamp`)
   never has or inherits `leading-none`: the 1.0 line box cuts off descenders; give it
   `leading-[1.3]` or the type token's own line-height. *Why:* one scale keeps every screen dense and even.
6. **Tabular figures.** Any column or row of numbers, times or IDs gets `tabular-nums` (built
   into `.field`, `.data-table`, StatTile, Pager). *Why:* compared numbers must line up.
7. **Lucide icons** from `lucide-react` only, outline, `aria-hidden="true"` when decorative,
   muted unless they mark a state. Sizes: 15px in buttons/inputs (Button and Input do it), 16px in
   nav and rows, 12–14px inside dense captions.
   No other icon set, no emoji, no unicode glyph icons. *Why:* one icon voice, readable at size.
8. **Copy:** written in English in the code and shown in English or Bahasa Indonesia. Every text a person
   reads goes through `t()` from `src/i18n/t.ts` (`t('Save draft')`, values as `t('{0} messages', n)`), with
   its Indonesian line in `src/i18n/id.ts`; `i18n.test.ts` fails on a missing or unused line and on
   bare text in JSX. Indonesian runs longer: check both languages at 390px. Sentence case, plain and operational. Buttons and menu items name the action
   on the object ("Save draft", "Delete permanently", "Add PIC"). No emoji, no exclamation marks,
   no "I"/"we". Statuses are short nouns ("Sent", "Needs review"). Empty states say what the
   screen is for and how it fills. Working labels end in "…" ("Saving…"). *Why:* it is
   a dashboard people scan all day.
9. **Server data is never translated or reworded:** customer and bot messages, category codes
   (`SALES`, `HR`, `SUPPLIER`, `JOB`, `EXIM`, `OTHERS`), team names, policy notes, API error
   messages, the Indonesian contact line sent to customers. *Why:* it is the record, not our copy.
10. **Dates via the format helpers:** `formatClock` "13:15", `formatDate` "2026-10-23",
    `formatDateTime` "2026-10-23 13:15", `formatRecent` (time today, date before) — ISO, 24-hour,
    local time, "—" when missing. Never `toLocaleDateString` / `toLocaleTimeString` / `Intl` /
    `en-GB`. File names are exempt. *Why:* one format that sorts and lines up.
11. **Every category has its own pastel,** the same on every screen: `<CategoryPill code={code}/>` for a
    label (square), `categoryColor(code)` for its bar or dot (`ui/category.ts`). Never a local map. A state is
    a `StatusPill` (round, with a dot), so a green category and a green state never look alike. *Why:* people
    find their department by colour, and shape keeps it apart from a state.
12. **WCAG AA 4.5:1 for text** in both themes. Amber text is `text-status-amber-text`, never
    `text-status-amber`; never green as text; never fade text with `opacity-*` to look secondary — use
    `text-muted`. A changed chart colour goes through the palette check in `references/tokens.md`.
13. **No page-level horizontal scroll at 1280px and 390px.** `min-w-0` on flex/grid children,
    `minmax(0, …)` grid columns, `flex-wrap` toolbars, wide tables scroll inside their own
    container with a `minWidth`, `relative` on a scroller that holds Toggles. *Why:* phones and
    narrow laptops are real users; the PIC registry broke this once.
    **No page-level vertical scroll on full-height screens** (inbox, playground): every scroller has the
    `scrollbar` class, which is `position: relative`. Without it hidden helpers (`sr-only` words, Radix's
    native select) hang from the page and stretch it into a blank half. Test with a long thread scrolled to its top.
14. **No fake data.** Show only what the API returns. No illustrative numbers, deltas, charts or
    fields "from the mockup" without a backend; a missing value is "—". *Why:* an operations
    dashboard that invents numbers cannot be trusted.
15. **No `<h1>` in pages.** The top bar shows the title (`pageTitle()` in `shell.tsx`); a page
    starts with a `PageBar` (filters or one muted line on the left, actions on the right). New routes
    add their title to `NAV_GROUPS` in `shell.tsx`.
16. **Restyling never changes behaviour:** same queries and query keys, mutations, payloads,
    validation, role checks, URLs and paging. A UI task that needs a new endpoint is a separate,
    explicit backend change.
17. **Recharts children stay direct children.** Never wrap axes, grid, tooltip or series in a
    Fragment or a custom wrapper component; use one `{cond && <XAxis/>}` per child. *Why:*
    Recharts 2 only sees direct children, so wrapped axes vanish and tooltips show the row index.

## Extending the foundation

Build locally (in the page file, or a `parts.tsx` in the page's folder) when one page needs it.
Promote to `src/ui` when a second page needs the same thing, or when it is a design-system
primitive. Never copy a foundation component and tweak it; add a prop instead.

When you add or change a primitive:
1. Put it in the matching `src/ui/*.tsx` (actions → `button.tsx`, pills → `status.tsx`, form
   controls → `forms.tsx`, sheets/overlays → `surfaces.tsx`, tables → `table.tsx`, charts →
   `charts.tsx`, menus → `menu.tsx`) or a new file there.
2. Re-export it (and its prop types) from `src/components.tsx`. Keep every existing export name
   and prop working; old names stay as adapters.
3. JSDoc the component and every prop: size, default, when to use it.
4. Tokens only, both themes, keyboard and ARIA (labels, roles, focus return), focus halo
   `focus-visible:shadow-focus focus-visible:outline-none`, 120ms colour transitions.
5. Pure helpers (no React) go in a plain `.ts` file with a `*.test.ts` next to it (`node:test` +
   `node:assert/strict`). Modules tested under Node import them with the `.ts` extension
   (`'../ui/format.ts'`), not through `components.tsx`.
6. New Tailwind theme keys go in `tailwind.config.ts`; new font-size/shadow/radius names also go
   in the `classGroups` of `cn()` in `src/lib.ts`, or tailwind-merge will drop classes. New CSS
   variables get a light value on `:root` and, if different, a dark value on
   `[data-theme="dark"]`, with a contrast check.
7. Update `references/components.md` / `tokens.md` in this skill so the map stays true.

## Pre-merge checklist

- [ ] Only `components.tsx` exports and token classes; nothing in "use this, not that" violated.
- [ ] At most one filled button on the screen or in the dialog.
- [ ] No page `<h1>`; title comes from the shell; caption is one muted line.
- [ ] Loading, empty, error and permission (`Locked`) states all exist and read well.
- [ ] Copy: through `t()` with an Indonesian line, sentence case, no emoji, no "!", server data untouched.
- [ ] Dates through the format helpers; numbers `tabular-nums`; categories without a tone.
- [ ] Every icon-only control has a `label` / `aria-label`; dialogs and menus work by keyboard.
- [ ] Light and dark checked; no horizontal page scroll at 1280px and 390px; on a phone no table or strip scrolls sideways.
- [ ] Behaviour unchanged (queries, payloads, roles, URLs, paging) unless the task says otherwise.
- [ ] Commands below pass.

Run from the repo root (the web container's working directory is `apps/web`):

```sh
bash .claude/skills/intec-ui/scripts/check-ui.sh                 # banned classes, hex, dates, h1, emoji…
docker compose exec -T web sh -c "npx tsc --noEmit"
docker compose exec -T web sh -c "node ../../scripts/node-test.mjs src"
docker compose exec -T web sh -c "npx vite build --outDir /tmp/build-check"
docker compose restart web   # before ANY browser check: the dev server does not hot-reload on this Windows bind mount
```

Without the script, the quick grep is:
`grep -rnE "text-white|text-slate-[0-9]|bg-white|text-cyan-|bg-\[#|\bglass\b|gradient-text|dark:|toLocale(Date|Time)String" apps/web/src --include=*.tsx --include=*.ts`
(should print nothing)
plus `grep -rnE "#[0-9a-fA-F]{3,8}\b" apps/web/src --include=*.tsx --include=*.ts` (only the
`theme.tsx` meta line may match).

Intentional exceptions the script already allows: hex in `index.css` and the `theme-color` meta in
`theme.tsx`; `<h1>` in `shell.tsx` (top-bar title) and `pages/login.tsx` (outside the shell);
`font-bold` on the "ITG-Assistant" wordmark.

Browser check (dev server `http://localhost:5173`): the user signs in — never type an admin
password. Never press anything that sends a real WhatsApp message or email (Resend forward, send
test email, Close session on real data). Compare with the mockup in `ui-reference/` when building
a new screen; the mockup is reference only and never imported.
