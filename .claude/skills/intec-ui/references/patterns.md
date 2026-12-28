# Page patterns

Sketches lifted from the migrated pages (trimmed). Open the named file when you need the full
version. Imports: components from `'../components'`, icons from `'lucide-react'`, `cn`/`api` from
`'../lib'`.

## Contents
1. Standard page body
2. Stat tile row
3. Card with header actions, card grids
4. Reminder rows (label + hint + count)
5. Data table with server paging (URL state)
6. Filters with Segmented kept in the URL
7. Full-bleed layouts (`useFullBleed`)
8. Settings-style left tabs
9. Dialogs and confirmations
10. Empty, loading and error states
11. Alerts and notices
12. Row menus and row actions
13. Toasts after a save
14. Responsive rules
15. Screens not built yet (mockup map)

## 1. Standard page body — `pages/overview.tsx`, `pages/knowledge.tsx`

The shell's top bar shows the title (`pageTitle()` in `shell.tsx`), so a page has **no `<h1>`,
no eyebrow, no big description**. It starts with a `PageBar` (filters or one muted
line on the left, actions on the right), then a `gap-6` stack. A new route gets its title by adding it to
`NAV_GROUPS` in `shell.tsx`.

```tsx
return <div className="flex flex-col gap-6">
  <PageBar actions={<>
    <IconButton icon={RefreshCw} label="Refresh" loading={query.isFetching} disabled={query.isFetching} onClick={() => query.refetch()}/>
    <Button variant="advance" icon={Upload} onClick={openUpload}>Upload file</Button>  {/* the one filled action */}
  </>}>
    <p className="m-0 text-body text-muted">Documents the assistant reads before it answers</p>
  </PageBar>
  {/* notices, stat row, cards … */}
</div>;
```

## 2. Stat tile row — `pages/overview.tsx`, `pages/reporting.tsx`

One bordered row split by hairlines, wrapping on a phone. Values formatted
(`value.toLocaleString()` for counts), captions explain the number; `attention` is a dot.

```tsx
<StatRow>
  <StatTile label="New conversations" value={count(t.new_conversations)}
    caption={`${count(t.inbound_messages)} messages from ${count(t.customers)} customers`}/>
  <StatTile label="Needs manual review" value={count(t.needs_manual_review)}
    attention={t.needs_manual_review > 0 ? 'amber' : undefined} caption="…"/>
</StatRow>
```
Only metrics the API returns. No invented deltas, no "Median first reply" without data.

## 3. Card with header actions, card grids — `pages/overview.tsx`, `pages/reporting.tsx`

```tsx
<section className="grid gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
  <Card title="Messages by hour" subtitle="Today, WIB · per message">
    <LineChart height={220} series={SERIES} data={rows} ariaLabel="Messages by hour today"/>
  </Card>
  <Card title="Categories today" subtitle="…"
    actions={<ButtonLink to="/reporting" variant="ghost" size="sm" iconRight={ArrowRight}>Reporting</ButtonLink>}>
    <BarList data={cats.map((c) => ({ label: c.category, value: c.total }))} ariaLabel="…"/>
  </Card>
</section>
```
- Grid columns are always `minmax(0, …)` so a wide child cannot push the page sideways.
- Header `actions`: a ghost `ButtonLink` "See all"-style link, a compact search, a `Segmented`,
  a `Toggle`, a `StatusPill` summary ("All clear" / "3 open"), or an outline `size="sm"` button.
- A card holding a full-width table or list: `padding={0}`, then
  `<div className="mt-3 border-t border-hairline">…</div>` under the header (see `LatestConversations`).

## 4. Reminder rows — `pages/overview.tsx` (`Row`, `Status`)

```tsx
<div className="flex items-center gap-3 rounded-md border border-hairline px-3 py-2.5">
  <div className="min-w-0 flex-1">
    <div className="text-body font-medium text-ink">{label}</div>
    <div className="text-small text-muted">{hint}</div>
  </div>
  <StatusPill tone={value > 0 ? tone : 'neutral'} className="tabular-nums">{count(value)}</StatusPill>
</div>
```
Clickable version: wrap in `<Link className="block rounded-md focus-visible:shadow-focus focus-visible:outline-none">`
and add `transition-colors duration-fast hover:bg-hover` to the row.

## 5. Data table with server paging (URL state) — `pages/inbox/list-state.ts`, `conversation-table.tsx`

State lives in the URL (`page`, `size`, `q`, filters), so Back and shared links reproduce the view.
Any change other than the page resets to page 1. The query keeps the previous page while the next
loads.

```ts
const [params, setParams] = useSearchParams();
const page = Math.max(1, Number(params.get('page')) || 1);
const pageSize = PAGE_SIZES.includes(Number(params.get('size')) as …) ? Number(params.get('size')) : PAGE_SIZES[0];
const update = (changes: Record<string, string | null>) => setParams((current) => {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(changes)) value ? next.set(key, value) : next.delete(key);
  if (!('page' in changes)) next.delete('page');
  return next;
}, { replace: true });
const query = useQuery({ queryKey: ['conversations', { page, pageSize, search, status }], queryFn: …, placeholderData: keepPreviousData });
```
```tsx
<Card padding={0}>
  <div className="flex flex-wrap items-center gap-3 border-b border-hairline p-3">
    <Input compact icon={Search} value={typed} onChange={…} aria-label="Search conversations" className="w-full sm:w-80"/>
  </div>
  {query.isPending ? <div className="p-6 text-small text-muted" role="status">Loading conversations…</div>
    : query.isError ? <Empty title="Conversations unavailable" body={query.error.message}/>
    : <DataTable columns={columns} rows={rows} rowKey={(c) => c.id} rowHeight={48} caption="Conversations"
        onRowClick={(c) => navigate(linkTo(c.id))} empty={<EmptyList list={list}/>}
        footer={meta && meta.total > 0 && <div className="border-t border-hairline">
          <Pager page={meta.page} pageSize={meta.page_size} total={meta.total} pageSizes={[...PAGE_SIZES]}
            busy={query.isFetching} onPageChange={setPage} onPageSizeChange={setPageSize}/>
        </div>}/>}
</Card>
```
Search input: local `typed` state, debounced (~300ms) into the URL `q`.

## 6. Filters with Segmented kept in the URL — `pages/inbox/inbox.tsx`

```tsx
const FILTERS = [{ id: 'all', label: 'All' }, { id: 'review', label: 'Needs review' }, …];
<Segmented label="Filter conversations" value={list.filter} onChange={list.setFilter} options={FILTERS}/>
// setFilter(next) → update({ review: next === 'review' ? '1' : null, status: isSessionStatus(next) ? next : null })
```
Only offer filters the server supports. Local-only toggles that do not need to survive a reload
may stay in `useState` (Reporting's date range, the PIC registry "Needs attention" switch).

## 7. Full-bleed layouts — `pages/inbox/inbox.tsx`, `pages/rules/rules-page.tsx`

`useFullBleed()` removes the shell's padding and 1400px cap while the page is mounted.

Email (`?channel=email`) is laid out like Gmail instead: `mail-list.tsx` fills the page and
`mail-pane.tsx` opens in its place, both from the same `useConversationList` state.

Three-pane inbox (fills the viewport, panes scroll on their own):
```tsx
useFullBleed();
return <div className="flex h-[calc(100vh-56px)] min-h-0 flex-col">
  <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline bg-card px-4 py-2.5 sm:px-6">…toolbar…</div>
  <div className="flex min-h-0 flex-1">
    {/* list (conversation-list.tsx) · thread (thread-pane.tsx) · context (context-panel.tsx) */}
    <div className="w-full flex-none flex-col border-hairline bg-card lg:w-[260px] lg:border-r xl:w-[320px]">…</div>
    <section aria-label="Conversation thread" className="min-w-0 flex-1 flex-col bg-page">…</section>
    <aside className="scrollbar hidden w-full flex-none flex-col overflow-y-auto border-l border-hairline bg-card lg:w-[300px] xl:flex">…</aside>
  </div>
</div>;
```
Edge-to-edge sticky bar, normal content below (Category routing):
```tsx
useFullBleed();
return <div className="min-w-0">
  <div className="sticky top-14 z-10 border-b border-hairline bg-card">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-6">…pill · summary · actions…</div>
  </div>
  <div className="flex w-full max-w-[1400px] flex-col gap-4 p-4 sm:p-6">…</div>
</div>;
```
Below `lg` (1024px) show one pane at a time (`hidden lg:flex`), with a Back link.

## 8. Settings-style left tabs — `pages/settings.tsx`

Vertical tablist on the left from `md`, a `Select` on phones, open tab in the URL
(`?tab=pic`), arrow keys move, roving `tabIndex`. Tabs today: General (Testing mode, Career
link), PIC registry, Email sender (Gmail sender, forward recipients), Account.
```tsx
<div className="grid max-w-[1200px] grid-cols-1 gap-6 md:grid-cols-[150px_minmax(0,1fr)] xl:grid-cols-[200px_minmax(0,1fr)]">
  <div role="tablist" aria-label="Settings sections" aria-orientation="vertical" className="scrollbar flex gap-0.5 overflow-x-auto md:flex-col md:overflow-visible">
    {TABS.map((entry, index) => <button key={entry.id} id={`settings-tab-${entry.id}`} type="button" role="tab"
      aria-selected={on} aria-controls="settings-panel" tabIndex={on ? 0 : -1} onClick={…} onKeyDown={(e) => onKey(e, index)}
      className={cn('h-8 shrink-0 whitespace-nowrap rounded-sm px-2.5 text-left text-body transition-colors duration-fast hover:bg-subtle',
        'focus-visible:shadow-focus focus-visible:outline-none', on ? 'bg-subtle font-semibold text-ink' : 'font-medium text-muted')}>
      {entry.label}</button>)}
  </div>
  <div id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`} className="flex min-w-0 flex-col gap-6">…cards…</div>
</div>
```
Horizontal panel tabs inside a page: the `Tabs` component (`rules/rules-editor-shell.tsx`, with a
`CountBadge` per tab). A list + detail editor: `MasterDetail` / `MasterItem` in `rules-shared.tsx`.

## 9. Dialogs and confirmations — `settings/pic-form-dialog.tsx`, `pages/knowledge.tsx`, `inbox/close-session.tsx`

Form dialog: the form has an `id`, the footer submit button points at it, `busy` blocks dismissal,
errors sit next to their fields and a summary `Alert` on top.
```tsx
<Dialog width={520} title={editing ? `Edit ${editing.name}` : 'Add PIC'} description="Nothing is saved until you press Save changes." busy={busy} onClose={onClose}
  footer={<>
    <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
    <Button type="submit" form="pic-form" variant="commit" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</Button>
  </>}>
  <form id="pic-form" onSubmit={submit} noValidate className="flex flex-col gap-4">
    {serverError && <Alert tone="critical" title="Not saved">{serverError}</Alert>}
    <div className="grid gap-3.5 sm:grid-cols-2"><Input label="Name" error={shown('name')} …/>…</div>
  </form>
</Dialog>
```
Destructive or irreversible step: `ConfirmDialog` naming the object and the consequence, with the
softer alternative when there is one.
```tsx
{deleting && <ConfirmDialog title={`Delete ${deleting.name}?`} confirmLabel="Delete PIC" busy={remove.isPending}
  body={<>… will no longer receive messages. This cannot be undone; switch the PIC off instead if it is only for a while.</>}
  onConfirm={() => remove.mutate(deleting)} onCancel={() => setDeleting(null)}/>}
```
Non-destructive confirmation (archive): `tone="primary"`. Working labels: "Saving…", "Deleting…".

## 10. Empty, loading and error states

```tsx
{query.isError ? <Card><Empty title="Reporting unavailable" body={query.error.message}/></Card>
  : !data ? <Card className="p-6 text-body text-muted" role="status">Loading reporting…</Card>
  : rows.length === 0 ? <Empty icon={FileText} title="No documents yet"
      body="Upload the first approved document so the assistant can use it as reference."
      action={<Button variant="outline" icon={Upload} onClick={openUpload}>Upload file</Button>}/>
  : …}
```
- Loading: one muted line with `role="status"` ("Loading conversations…"); no skeleton art.
- Error: "X unavailable" / "Could not load …" + the server message as body.
- Empty: say what the screen is for and how it fills; distinguish "nothing yet" from "nothing
  matches this filter" (offer to clear it). Inside a card section, `Empty` sits in a
  `border-t border-hairline` wrapper.
- A missing single value is `—` (`NO_DATE` for dates).

## 11. Alerts and notices — `pages/overview.tsx` (`Notices`), `pages/rules/rules-page.tsx`

Things that change what the numbers mean go above them:
```tsx
<Alert tone="warning" title="Testing mode is on">
  Only the 2 allowlisted numbers are processed. <Link to="/settings" className="font-medium text-ink underline">Settings</Link>
</Alert>
<Alert tone="warning" title="You have unsaved changes"
  action={<Button variant="outline" size="sm" onClick={back}>Back to the editor</Button>}>…</Alert>
```
Tones: `info`, `success`, `warning` (amber), `critical` (red, `role="alert"`).
Role restriction: `<Locked>Your role can view the rules only. Ask a rule editor or a super admin to make changes.</Locked>`.

## 12. Row menus and row actions — `pages/knowledge.tsx`, `settings/pic-directory.tsx`, `inbox/conversation-table.tsx`

Several actions per row → one `DropdownMenu` in a narrow last column:
```tsx
{ key: 'actions', label: <span className="sr-only">Actions</span>, width: 48, align: 'right', className: '!px-2',
  render: (doc) => <DropdownMenu label={`Actions for ${doc.title}`} items={actionsFor(doc)}/> }
```
One or two actions → ghost 28px `IconButton`s in a sticky right column. When the row itself is
clickable, stop the event so the buttons do not open the row:
```tsx
{ key: 'actions', label: <span className="sr-only">Actions</span>, align: 'right', sticky: 'right', render: (c) =>
  <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
    <IconButton icon={CircleX} label="Close this session" variant="ghost" onClick={…}/>
  </div> }
```
Dimmed archived rows: `rowClassName={(doc) => isArchived(doc) ? '[&>td:not(:last-child)]:opacity-60' : undefined}`.
Highlight a just-saved row briefly: `[&>td]:!bg-subtle` for ~2.6s.
Selected item in a list: `bg-hover shadow-[inset_3px_0_0_var(--brand-advance)]` + `aria-current`.

## 13. Toasts after a save — `settings/pic-directory.tsx`

```tsx
const toast = useToast();
onSuccess: () => toast({ title: `${pic.name} switched off`, body: 'Messages for this team go to the next PIC.',
  action: { label: 'Undo', run: () => setActive.mutate({ pic, active: true }) } }),
onError: (cause) => toast({ tone: 'error', title: `Could not change ${pic.name}`, body: cause.message }),
```
Pages that already show feedback inline (Knowledge) use `Alert tone="success"` / `"critical"`.

## 14. Responsive rules

- Shell: 228px rail from `lg` (1024px); below it a bottom bar (`BottomBar` in `shell.tsx`): four pages
  and "More", a sheet with the rest, the account, language, theme and sign out. A new page appears in it
  by itself through `NAV_GROUPS`.
- Unread: a green `CountBadge` and bold text mean "not opened by this account yet", in the menu, the lists and the
  bottom bar. Never show a total there. `unread` comes with each list row; opening a conversation clears it (`mark-read.ts`).
- Phones (rules at the end of `index.css`):
  - Nothing scrolls sideways. `DataTable` rows become cards below `md`: the first column is the title,
    `phone: 'aside' | 'wide' | 'hidden'` places the others, `phoneQuiet` folds empty rows. Never hand-write a `<table>`.
  - Form fields are 16px on touch: under that an iPhone zooms in and stays zoomed. Never lock zooming in the viewport tag.
  - Heights use `dvh` or `.page-fill`, never `100vh`. Anything pinned to the bottom adds `var(--bottombar)`.
  - `useFullBleed(true)` while one conversation is open: it gets the whole screen and shows its own way back.
  - Dialogs are bottom sheets, toasts come from the top, controls grow to 36–44px by themselves.
  - More than three tabs become a `Select`; a header with more than two actions puts the rest in a `DropdownMenu`.
- Every flex/grid child that holds text or tables: `min-w-0`. Toolbars: `flex flex-wrap … gap-3`.
- Wide tables: `DataTable minWidth={880}` (or `min-w-[880px]` on a hand-built table) inside the
  table's own scroller; row actions `sticky: 'right'`; scroller `relative` when it holds Toggles.
- Long text: `truncate` with a `title`, or `break-words` in fact grids; `max-w-full` on selects.
- Must hold at 1280px and 390px wide in both themes: no page-level horizontal scroll
  (`document.documentElement.scrollWidth <= clientWidth`).

## 15. Screens not built yet (mockup map)

`ui-reference/WA Assistant Console.dc.html` (read only, never imported): shell 22–70, Overview
73–126, Inbox 128–376 (list 140, queue board 170, table 200, thread 247, context panel 319),
Playground 378–446, Category routing 448–526, Knowledge 528–578, Broadcast 580–626, Contacts
627–681, Reporting 682–729, Settings 731–849, sample data and the `CAT` map from 851. Use it for
layout and copy of a new screen, but build only what the API supports. Built since 2026-10-23:
take over and replying from the dashboard (`inbox/take-over.tsx`, `inbox/reply-composer.tsx`,
pure logic in `inbox/takeover.ts`); there is deliberately no "Return to AI", only Close. Out of
scope until a backend exists: quick replies, Broadcast, Contacts, manual reclassify, "Handover to
an agent" rules, the inbox queue board, notifications, PIC follow-up metrics (median first reply),
an editable WhatsApp number card. Removed on purpose (2026-10-28), do not rebuild from the mockup:
the WhatsApp connection status in the sidebar footer (shell 46) and the "WhatsApp number" /
connection card on Settings → General (741–749). The web app no longer calls
`GET /channels/status`; the sidebar footer is just the user card, theme toggle and Sign out.

## Few words, room to breathe (2026-12-23)

- A label says it, or the control is wrong: no hint that repeats the label, no paragraph under a card title.
  A subtitle is a few words. Consequences belong in the confirm dialog, once.
- A problem is shown once: on the tab that fixes it, with a dot in the Settings menu.
- Rows are separated by a hairline, not boxed inside a card that is already a box.
- What a role cannot open is not in its menu (`canOpen` in `departments.ts`); the shell shows one short
  state for a typed address. The API refuses the same things.
- Department admins use `pages/department/`; it reuses the Category routing and email cards with one
  category in them, so a change to a card shows in both places.

## Lists and conversations (2026-12-23)

- A list is a flat table: `<Card padding={0}>`, `TableToolbar` (search, filters, the add button right), visible column headers,
  one 56px row per item, `Avatar` + name with the second fact (email, number) under it, status as `StatusPill plain dot`,
  a `Toggle` where a row can be switched, and one `DropdownMenu` (⋮) last, sticky, with delete in red. No group header rows:
  the group is a column and a filter. The table must fit at 1280 without scrolling sideways past a control.
- A column shows what differs between rows. "Sent" on every row is noise: show what needs attention, or "—".
- Chat: customer left (white), assistant right (pastel green), colleague right (pastel brown). The name stands above the first
  message of a run, time and delivery inside the bubble, a day divider between days.
- What happened to a message goes under it in `MessageNotes`, one `Note` per thing, as a sentence. A failure is said once, in red,
  with its button; the full explanation is in the tooltip and in Details.
- The side panel shows each fact once and leaves out what is empty or normal.

## Opened, not opened, open now (conversation lists)

Row ground, in the list, the mail list and the table: `bg-tint` (green) with a semibold name and the
count = not opened yet by this account; plain = opened; `bg-brown` = the one open beside the list.
Colour is never alone: the weight and the `CountBadge` say the same.

## One person, several teams (PICs)

`pic_contacts` has a row per team; the screen shows one row per person (`peopleOf`) with a
`CategoryPill` per team, and one form saves all teams at once (`POST /pic/people`). Several choices
out of a short list are pressable pills (`aria-pressed`), grouped by category, not a multi-select.

## Logins and teams (Settings)

- A PIC is not typed in twice. `UserFormDialog` opens on "For a PIC" (or with `person` from the PICs
  tab): name, email and access come from the PIC, and only a role and a password are asked.
- What an account sees is always drawn by `AccessPills` and chosen with `AccessPicker`
  (`settings/access-parts.tsx`). "All teams" is stored as no teams, so a team added later is included.
- A department admin sees whole departments, so the picker shows the teams as text, not as chips.
- Teams to choose are `TeamChip` (`aria-pressed`), in the PIC form as in the user form.
