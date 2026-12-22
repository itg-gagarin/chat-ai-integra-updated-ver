# UI Redesign — arsip prompt agent

Prompt yang dipakai (atau disiapkan) untuk tiap paket kerja di `docs/UI-REDESIGN-PLAN.md`.
Bisa dijalankan ulang di agent lain bila paket perlu dikerjakan ulang. Jangan jalankan dua agent
untuk paket yang sama secara bersamaan: mereka mengubah file yang sama.

## WP0 — Fondasi, shell, login

Dijalankan oleh agent PM pada 2026-10-23. Versi di bawah adalah versi mandiri (tanpa server
mockup lokal), siap ditempel ke agent lain.

````text
You are the implementing agent for work package WP0 (foundation, shell, login) of a UI redesign of the
web dashboard in the repo at D:\Rizal-Dev\chat-ai-integra (Windows; if you use a shell, use POSIX syntax
with paths like /d/Rizal-Dev/chat-ai-integra). Report back when done; do not continue to other packages.

## Read first (mandatory)
1. docs/UI-REDESIGN-PLAN.md — the full plan. Follow §2 (decisions), §4 (rules for all agents) and
   §5 WP0 exactly.
2. ui-reference/_ds/intec-design-system-1311711f-1727-461b-9416-08651a483811/README.md — INTEC visual rules.
3. ui-reference/_ds/intec-design-system-1311711f-1727-461b-9416-08651a483811/tokens/*.css — tokens
   (light + [data-theme="dark"]).
4. ui-reference/WA Assistant Console.dc.html — the mockup. Lines 1–70 are the shell (sidebar + topbar);
   the rest shows how components are used. _ds_bundle.js in the DS folder holds the original component
   implementations (Button, Card, StatTile, StatusPill, CountBadge, Segmented, Toggle, Input, Select,
   Dialog, charts): read it for exact sizes and states, but do NOT import it into the app.
5. The current app: apps/web/src/index.css, apps/web/tailwind.config.ts, src/components.tsx,
   src/shell.tsx, src/main.tsx, src/auth.tsx, src/lib.ts, src/toast.tsx, src/pages/login.tsx,
   src/pages/placeholder.tsx. Skim a few pages (pages/overview.tsx, pages/settings/pic-directory.tsx)
   to see how the existing primitives and global classes (muted, field, eyebrow, panel, glass,
   scrollbar) are used: every existing page must keep compiling and still look acceptable afterwards.

## Decisions already made
- Visual restyle only, to the INTEC design system (light, slate, signal green). No new product features.
- All UI text in English, sentence case, no emoji, no exclamation marks. Server data is not translated.
- Light AND dark theme. Default light, toggle persisted in localStorage.

## Your task (WP0 only)
- Tokens and fonts:
  - Port the INTEC tokens (light + dark) and base styles into the web app.
  - Copy the Inter and IBM Plex Mono woff2 files from ui-reference/_ds/.../fonts/ into
    apps/web/src/assets/fonts/ (or apps/web/public/fonts/), and load them with @font-face.
- Remove the old look, keep the old class names:
  - Remove the old dark glass look: radial gradients, the grid overlay, .glass, .panel, .eyebrow,
    .gradient-text, and the dark .field.
  - Keep the global class NAMES that existing pages use (muted, field, eyebrow, panel, scrollbar,
    desktop-only, drawer-open) working with INTEC equivalents, so pages not yet migrated still render
    sensibly.
- Tailwind: map theme colors, radius, shadows and font sizes to the CSS variables (e.g. bg-page, bg-card,
  text-ink, text-muted, border-hairline, bg-advance, text-advance-ink, bg-commit, plus status
  amber/emerald/red/rose), so pages can use classes that follow the theme in light and dark.
- Theme provider: add src/theme.tsx.
  - Set data-theme on <html>, default light.
  - Persist the choice in localStorage, wrapping every access in try/catch.
  - Provide a toggle.
- Primitives: rebuild the shared primitives listed in the plan (§5 WP0) to match the DS.
  - Button (advance, commit, secondary, outline, destructive, ghost; sizes sm/md; icon), IconButton.
  - Card (title, subtitle, icon, actions, footer, padding).
  - StatTile (label, value, unit, delta, deltaTone, caption, accent).
  - StatusPill (tone + dot), CountBadge.
  - Input (icon, compact, label, hint, error, mono), Select, Textarea, Toggle, Segmented, Field.
  - Dialog, ConfirmDialog, Tooltip, Empty, Locked, Collapsible.
  - Standard table styling + Pager.
  - LineChart, BarChart, DonutChart on recharts (already a dependency): single series green;
    categorical palette green/indigo/amber/rose/emerald; DS gridlines; ink tooltip.
  - Keep every name currently exported from src/components.tsx (Badge, Card, Button, Field, Input,
    Select, Empty, Locked, etc.) available, as the new component or an adapter, so all pages compile
    unchanged.
  - Give each primitive's props a short JSDoc.
- Shell: rebuild src/shell.tsx per the mockup and the plan.
  - Sidebar: 228px, white; wordmark "AI ITG" + "WA Assistant".
  - Nav groups:
    - Monitor: Overview /, Conversations /conversations, Reporting /reporting.
    - Assistant: Playground /playground, Category routing /rules, Knowledge base /knowledge.
    - Workspace: Settings /settings.
  - Sidebar footer:
    - WhatsApp status (from the new endpoint below).
    - User card (initials, name, role from useAuth).
    - Theme toggle and logout.
  - Topbar (56px):
    - Page title.
    - Pill "Policy vN live" (emerald), from GET /rules/policy. Check the response shape in
      apps/api/src/rules/rule-policy.controller.ts and its service.
    - Pill "Testing mode on/off", from GET /settings/testing-mode.
    - No notification bell.
  - Keep the mobile drawer (< 1024px), the sidebar collapse, and the existing scroll-lock behaviour.
  - All shell text in English, sentence case.
- Other pages: restyle login.tsx, placeholder.tsx and toast.tsx in English.
- Backend (the only backend change allowed): add GET /api/v1/channels/status.
  - Guarded by AdminGuard.
  - Returns { data: { connected: boolean, status: string | null, last_event_at: string | null } }
    from the most recent channel_sessions row. See how channel_sessions is written in
    apps/api/src/channels/channel-message.service.ts to decide what "connected" means.
  - Put it in the channels controller plus the history service or a tiny service.
  - Add a unit test in the style of the neighbouring specs. No schema change.

## Rules
- Do NOT commit or push. Do NOT edit anything under ui-reference/. Do NOT touch page files other than
  login and placeholder (other agents will own them after you).
- No behaviour changes beyond the visuals and the one endpoint.
- Never send real WhatsApp messages or emails. Never type an admin password anywhere.
- Containers are already running (docker compose services api, web, postgres). Source dirs are
  bind-mounted and the web dev server hot-reloads; after API changes run `docker compose restart api`.
  For files with CRLF line endings, prefer an exact-replace edit tool over sed/node string replacement.
- Must pass before you report:
  - docker compose exec -T web sh -c "npx tsc --noEmit"
  - docker compose exec -T web sh -c "node ../../scripts/node-test.mjs src"
  - docker compose exec -T api sh -c "SALES_INTAKE_REPLY_MODE= npx vitest run"
  - docker compose exec -T web sh -c "npx vite build"   (production build must succeed)
- If you can, check the rendered result in a browser yourself, only on pages that need no login
  (http://localhost:5173/login, light and dark).

## Report back (concise)
1. Files changed or added.
2. The primitive API (component names + key props) the page agents should use, and the Tailwind class
   names you mapped (bg-card, text-muted, border-hairline...). This becomes the contract for WP1–WP5,
   so be precise.
3. Decisions you made yourself, and anything you could not match to the mockup.
4. Command results (tsc, web tests, API tests, vite build).
````

## WP1–WP5 (dijalankan paralel oleh agent PM, 2026-10-23)

Setiap prompt = **bagian umum** di bawah + **bagian khusus** paket itu.

### Bagian umum (awal setiap prompt WP1–WP5)

````text
You are the implementing agent for one work package of a UI redesign of the web dashboard in the repo at
D:\Rizal-Dev\chat-ai-integra (Windows; shell commands use POSIX syntax with paths like
/d/Rizal-Dev/chat-ai-integra). Four other agents are working IN PARALLEL in the same working tree on other
pages. Report back when done; do not work on other packages.

## Read first (mandatory)
1. docs/UI-REDESIGN-PLAN.md — especially §2 (decisions), §4 (rules), your package in §5, and §5a (the
   foundation contract: Tailwind classes and components you must use). The foundation is frozen.
2. ui-reference/_ds/intec-design-system-1311711f-1727-461b-9416-08651a483811/README.md — visual rules.
3. The mockup ui-reference/WA Assistant Console.dc.html, at the line range given for your screens in §5a.
   The x-dc script from line 851 holds the sample data, labels and wording.
4. The foundation code you will use: apps/web/src/ui/*.tsx (JSDoc on every component),
   apps/web/src/components.tsx, apps/web/src/shell.tsx (useFullBleed), apps/web/tailwind.config.ts.
5. The current code of the files you own (listed below), and the API responses they use.

## Rules
- Edit ONLY the files listed as yours. Everything else is read-only, including the foundation, other
  pages, the API, and ui-reference/. If you need a foundation change, do not make it: describe it in your
  report.
- Do NOT commit or push.
- Restyle only: keep every query, mutation, validation, role check, URL, and paging behaviour as it is.
  Do not invent data. Mockup elements whose data the API does not provide are left out (no fake numbers,
  no "coming soon" stubs). Features listed as out of scope in §9 are not built.
- All UI text in English, sentence case, no emoji, no exclamation marks. Server data is not translated.
  If a test asserts old Indonesian text in a file you own, update the assertion to the new English text;
  never delete a test.
- Use only the §5a token classes and components. No raw hex colours, no old dark classes (text-white,
  text-slate-*, border-white/..., bg-white/..., text-cyan-*, glass, gradient-text, eyebrow headings).
  It must look right in light AND dark theme. The top bar already shows the page title: drop the page's
  own big h1/eyebrow/description block (a one-line muted caption like the mockup's is fine).
- Exactly one green advance button per screen, at most; commit (indigo) is for saving inside a card.
- Never send real WhatsApp messages or emails, never click resend/close/test-send on real data, never
  type an admin password anywhere.
- Must pass before you report:
  - docker compose exec -T web sh -c "npx tsc --noEmit"
  - docker compose exec -T web sh -c "node ../../scripts/node-test.mjs src"
  - docker compose exec -T web sh -c "npx vite build --outDir /tmp/build-<your WP number>"
  (Other agents run the same commands; a failure in a file you do not own is theirs: mention it, do not
  fix it.)

## Report back (concise)
1. Files changed or added.
2. How each mockup element was handled: built, adapted, or left out (and why).
3. Foundation change requests, if any.
4. Command results.
````

### WP1 — Overview + Reporting

````text
## Your package: WP1 — Overview + Reporting
Files you own: apps/web/src/pages/overview.tsx, apps/web/src/pages/reporting.tsx.
Read-only for you but used by Overview: apps/web/src/pages/conversation-thread.ts (owned by the WP2 agent;
it keeps its export names stable).
Mockup: Overview lines 73–126, Reporting lines 682–729.
- Overview: muted caption line + Refresh (outline) button; 4 StatTiles; card "Messages by hour" (LineChart)
  and "Categories today" (DonutChart); card "Needs attention" (bordered rows with a StatusPill count) and
  card "Latest conversations" (48px rows: initials avatar, name, preview, category pill, status pill with
  dot, time; click opens /conversations/:id). Map these onto the data the current page already loads
  (inspect apps/api/src/reporting/* for the response shapes). Keep the existing period/refresh behaviour.
- Reporting: Segmented range control, StatTiles, conversations-per-day LineChart, by-category BarChart,
  and the existing tables/export restyled with DataTable. Metrics the API does not have ("Taken over",
  "Median first reply", "Handed to an agent" unless an equivalent exists) are left out.
````

### WP2 — Conversations (inbox)

````text
## Your package: WP2 — Conversations (inbox)
Files you own: apps/web/src/pages/conversations.tsx, apps/web/src/pages/conversation-detail.tsx,
apps/web/src/pages/conversation-thread.ts, apps/web/src/pages/conversation-thread.test.ts,
apps/web/src/pages/conversation-export-button.tsx, and any new files under apps/web/src/pages/inbox/.
Do not edit apps/web/src/main.tsx (routes): keep /conversations and /conversations/:id working with the
existing route elements (you may make one render the other).
IMPORTANT: apps/web/src/pages/overview.tsx (WP1) imports formatTime, lastMessagePreview,
sessionPresentation and the ConversationSummary type from conversation-thread.ts. Keep those exports with
compatible signatures; sessionPresentation may return English labels and tones valid for StatusPill/Badge.
Mockup: Inbox lines 128–376 (three-pane list, thread, context panel; table layout at 200–245).
- Use useFullBleed() so the inbox fills the area under the top bar.
- Toolbar: Segmented filter mapped ONLY onto filters the server supports today (All, Needs review, and
  status filters the list endpoint accepts — check apps/api/src/channels/channels.controller.ts and
  conversation-history.service.ts), and a Segmented "Layout" with List | Table. Keep search, filter, page
  and page size in the URL as today.
- List layout (default): left list (search, rows with initials, name, time, preview, category pill,
  status pill), center thread (header with contact + status pill; message bubbles; system events as small
  chips), right context panel 300px (AI classification, Routing and delivery, Handover = current session
  state/PIC, Contact). Thread footer: a read-only status banner. NO composer, Take over, Return to AI,
  quick replies, Reclassify (out of scope).
- Table layout: the existing server-paged table, restyled (DataTable or data-table + Pager).
- Keep all existing actions and where they make sense put them in the thread header/context panel:
  Export Excel, Close session (with its confirmation), Resend forward per message.
- /conversations/:id opens the List layout with that conversation selected; deep links and the back
  behaviour keep working. On narrow screens (< 1024px) show one pane at a time.
````

### WP3 — Playground + Knowledge base

````text
## Your package: WP3 — Playground + Knowledge base
Files you own: apps/web/src/pages/playground.tsx, apps/web/src/pages/knowledge.tsx,
apps/web/src/pages/knowledge-labels.tsx.
Mockup: Playground lines 378–446, Knowledge lines 528–578.
- Playground: two columns. Left card "Test as a customer" (subtitle "Nothing is sent to WhatsApp or
  forwarded to a PIC", Reset, chat bubbles on the page ground, sample chips, input + green Run). Right:
  card "Decision" (category, confidence, forward to, reason) and card "Pipeline" (steps) filled from the
  simulation response the page already gets; plus whatever else the current page shows (session state,
  intake checklist, debug), restyled as cards. Keep the session/transcript behaviour exactly.
- Knowledge: caption + search + green Upload; StatTiles only from data the page already has (counts by
  status etc.); documents table (44px rows, file icon, label, department, language, chunks, status pill,
  updated, row actions menu with the existing actions). Keep upload, labels, archive/delete permissions.
````

### WP4 — Category routing

````text
## Your package: WP4 — Category routing
Files you own: apps/web/src/pages/rules.tsx, everything under apps/web/src/pages/rules/ (including
rules-state.test.ts), and apps/web/src/pages/rules-policy.types.ts (label text only; do not change types
or values that are sent to the API).
Mockup: Category routing lines 448–526.
- Draft bar: status pill (Draft vN / Published vN), change summary, History, Simulate, and the one green
  "Publish draft". Keep save/validate/publish/rollback/discard flows, confirmations, role checks and the
  unsaved-changes blocker exactly as they are.
- Layout: left column of category cards (code pill, name, PIC/summary if the data is available), right
  column of cards for the selected category: example messages (chips + Add example), Auto-reply (textarea
  + Toggle where the policy has an on/off), Forward to (the PIC chain if the data is available; otherwise
  a link to Settings), and the other existing editors (responses, product routing, intake, advanced,
  history, simulator) restyled as cards/tabs. The mockup card "Handover to an agent" is out of scope.
- Category codes stay as they are (SALES, HR, SUPPLIER, JOB, EXIM, OTHERS); their human labels become
  English.
````

### WP6 — Perapian & konsistensi (satu agent, setelah WP1–WP5 diterima)

````text
You are the implementing agent for WP6 (cleanup and consistency) of the UI redesign in the repo at
D:\Rizal-Dev\chat-ai-integra (Windows; shell commands use POSIX syntax with paths like
/d/Rizal-Dev/chat-ai-integra). You are the only agent working now. The working tree is on branch
ui-redesign; do NOT commit, push or switch branches.

Read first: docs/UI-REDESIGN-PLAN.md (§2, §4, §5a, and the "Hasil sapuan visual PM" and "Permintaan
perubahan fondasi" sections), the design-system README in ui-reference/_ds/.../README.md, and
apps/web/src/ui/*.tsx.

This time you MAY edit the foundation (apps/web/src/ui/*, components.tsx, index.css, lib.ts, theme.tsx,
shell.tsx, auth.tsx) and any page under apps/web/src/pages, but only for the items below. Restyle-only
rules still apply: no change to queries, mutations, payloads, validation, role checks, URLs or paging.

Items:
1. One shared category colour map. Overview, Reporting, Playground, the inbox (conversation-thread.ts
   categoryTone), Category routing and Settings (settings/pic-types.ts CATEGORY_TONE) each define their
   own, and they disagree. Put one map in the foundation (pill tone + chart colour per category SALES,
   HR, SUPPLIER, JOB, EXIM, OTHERS, following the mockup's CAT map in the x-dc script from line 851 of
   ui-reference/WA Assistant Console.dc.html) and use it everywhere. Keep existing exported helper
   names working (conversation-thread.ts is imported by overview.tsx; keep its tests passing).
2. Button as a router link: add a way to render Button with the same variants as a react-router Link
   (e.g. `ButtonLink` or an `as`/`to` prop), and replace the local "See all"-style link classes in
   pages with it.
3. Button loading/spinning icon: add a prop (e.g. `loading` or `iconSpin`) and use it for the Refresh
   buttons that currently pass a spinning icon as a child.
4. A shared dropdown menu (portal so cards do not clip it, keyboard: arrows, Enter, Escape, focus
   return). Replace the local RowMenu in pages/knowledge.tsx with it; use it wherever another page has
   built its own menu.
5. DataTable: accept a per-row className (e.g. `rowClassName(row, i)`), so dimmed archived rows are
   possible. Migrating the knowledge table to DataTable is optional.
6. Dates and times: one set of helpers in the foundation, following the design system (ISO dates,
   24-hour times, tabular figures): time "13:15", date "2026-10-23", date-time "2026-10-23 13:15",
   relative day labels only where a page already uses them ("Today"/"Yesterday"). Replace
   toLocaleString/toLocaleTimeString/en-GB/en-US formatting across all pages and the shell (the top-bar
   "Updated 01:40 PM", thread message times "10/23/2026, 1:15:26 PM", Settings and Category routing
   timestamps, export/download names untouched). Update tests that assert formatted strings.
7. Remove the temporary dark-class mapping block at the end of index.css. First grep the whole of
   apps/web/src for any remaining old classes (text-white, text-slate-*, border-white/..., bg-white/...,
   text-cyan-*, bg-[#...], glass, gradient-text) and fix those usages with §5a tokens, including the
   loading screen in auth.tsx. After removal nothing may depend on that block.
8. Do not touch the --text-muted token value (pending a user decision).

Must pass before you report:
- docker compose exec -T web sh -c "npx tsc --noEmit"
- docker compose exec -T web sh -c "node ../../scripts/node-test.mjs src"
- docker compose exec -T web sh -c "npx vite build --outDir /tmp/build-6"
Never send real WhatsApp messages or emails, never type an admin password. The dev server does not
hot-reload on this Windows bind mount: `docker compose restart web` before any browser check.

Report back (concise): files changed; for each item what you did; any place you chose not to change and
why; command results.
````

### SKILL — Skill UI proyek (setelah redesign selesai, 2026-10-23)

````text
You are the implementing agent for one task in the repo at D:\Rizal-Dev\chat-ai-integra (Windows; shell
commands use POSIX syntax with paths like /d/Rizal-Dev/chat-ai-integra). A project manager reviews your
work. Do NOT commit or push. Do NOT edit any application code (apps/**), ui-reference/ or docs/.

## Goal
Turn the finished INTEC redesign of the web dashboard into a Claude Code project skill, so that every
future change to the web UI (new pages, new cards, new components, restyles) stays consistent with it
without anyone re-reading the whole redesign. Create it at:
  .claude/skills/intec-ui/SKILL.md   (+ reference files next to it)

## Sources (read them; the CODE is the source of truth when sources disagree)
1. apps/web/src/ui/*.tsx and *.ts (button, status, forms, surfaces, table, charts, menu, category,
   format) and apps/web/src/components.tsx — the actual exported components, props and helpers.
2. apps/web/src/index.css and apps/web/tailwind.config.ts — the real tokens, Tailwind class names, the
   global CSS classes, and the commented WCAG deviations from INTEC.
3. apps/web/src/theme.tsx, apps/web/src/shell.tsx (page title in the top bar, useFullBleed, nav groups).
4. The migrated pages as worked examples: pages/overview.tsx, pages/inbox/*, pages/rules/*,
   pages/settings.tsx and pages/settings/*, pages/knowledge.tsx, pages/playground.tsx.
5. ui-reference/_ds/intec-design-system-*/README.md — the visual rules (colour is spent not spread,
   hairlines not shadows, density, type scale, pills, motion, iconography, copy voice).
6. docs/UI-REDESIGN-PLAN.md — the decisions (English UI, light + dark, restyle-only rules, out-of-scope
   features, operational notes). Its §5a contract is PARTLY OUTDATED (WP6 added ButtonLink, Button
   `loading`, DropdownMenu, DataTable rowClassName/minWidth, ui/category.ts, ui/format.ts,
   --status-amber-text, the muted token change): always prefer the code.
7. The mockup ui-reference/WA Assistant Console.dc.html for screen patterns not yet built.

## What the skill must contain
Keep SKILL.md short and imperative (well under 500 lines); put detail in reference files it links to.
- Frontmatter `name: intec-ui` and a `description` that makes it trigger whenever someone creates,
  changes or reviews anything in apps/web (pages, components, styles, copy, charts, tables, dialogs),
  including small tweaks, and NOT for backend-only work.
- The non-negotiable rules, each with its reason: tokens only (no raw hex, no arbitrary colours, no
  old dark classes), both themes must work, one advance (green) action per screen and commit (indigo)
  for saving inside a card, hairline instead of shadow, the type scale, tabular figures, Lucide icons
  at the documented sizes, English sentence-case copy without emoji or exclamation marks, server data
  not translated, ISO 24-hour dates via the format helpers, category colours via ui/category.ts,
  WCAG AA 4.5:1 for text (and which tokens were darkened for it), no page-level horizontal scroll at
  1280px and 390px, no fake data for elements the API does not provide.
- "Use this, not that": an inventory of the foundation components and helpers with their key props and
  one-line usage, and the Tailwind/CSS class vocabulary. Must match the code exactly (check every name).
- Page patterns with short code sketches taken from the real pages: standard page body (no h1; the top
  bar shows the title; optional one-line muted caption), stat tile row, card with header actions, data
  table with server paging (URL state), filters with Segmented kept in the URL, full-bleed layouts
  (useFullBleed), settings-style left tabs, dialogs and confirmations, empty/loading/error states,
  alerts, row menus.
- When to extend the foundation vs build locally, and how (add to src/ui, re-export from
  components.tsx, JSDoc, both themes, tests for pure helpers).
- A pre-merge checklist and the exact verification commands (web tsc, web tests, vite build, and
  `docker compose restart web` before any browser check because the dev server does not hot-reload on
  this Windows bind mount), plus a quick grep for banned classes/hex.
- Optional: a small read-only check script inside the skill folder (e.g. scripts/check-ui.sh) that greps
  apps/web/src for banned patterns (old dark classes, raw hex in className/style outside index.css and
  the theme meta, toLocaleDateString/toLocaleTimeString on dates, `<h1` in pages, emoji). If you add it,
  run it on the current code and make sure it reports nothing (or document intentional exceptions).

## Verify before reporting
- Every component, prop, helper and class named in the skill exists in the code (grep each one).
- The skill does not contradict index.css/tailwind.config.ts values.
- If you wrote a check script, show its output on the current tree.

## Report back (concise)
1. Files created, with line counts.
2. The skill description you chose and why it should trigger reliably.
3. Anything in the docs that contradicted the code and which you followed.
4. Check-script output (if any).
````

### WP5 — Settings

````text
## Your package: WP5 — Settings
Files you own: apps/web/src/pages/settings.tsx, everything under apps/web/src/pages/settings/
(pic-directory.tsx, pic-form-dialog.tsx, pic-types.ts, career-link-card.tsx, gmail-sender-card.tsx), and
apps/web/src/pages/testing-mode-card.tsx.
Mockup: Settings lines 731–849.
- Two-column layout: left vertical tab list (32px buttons, active = bg-subtle), right content. Suggested
  tabs: General (WhatsApp status card from GET /channels/status showing only fields the API returns, the
  testing mode card, the career link card), PIC registry, Email sender (the Gmail card), Account (the
  signed-in user). Keep the selected tab in the URL (?tab=...).
- PIC registry as a table (Name, Category pill, Team = routing key in mono, WhatsApp, Email, Priority,
  Active Toggle, sticky edit/delete icon buttons) with search and grouping/filter as today, plus the
  edit/create Dialog matching the mockup. Keep every validation (email required, contact share, routing
  key per category, duplicate number), the delete confirmation, and the SUPER_ADMIN-only rules.
- Gmail card: keep the connect/disconnect/test-send flows and the ?gmail= callback handling.
- Testing mode and career link: keep their behaviour; restyle.
````
