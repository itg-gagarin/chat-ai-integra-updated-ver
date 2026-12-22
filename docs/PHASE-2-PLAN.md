# Phase 2 implementation plan

Written 2026-12-22 from "ITG-A Phase 2 plan" (21-22 Dec) after checking it against this repository.
Item numbers are the ones in that plan.

| Built | Not in it |
|---|---|
| Item 2, migration `029` (built first, on request) | The publish gate of 10 test messages, and marking a team as unstaffed on purpose |

Baseline: `pnpm rules:validate` passes; API tests 1792 passed, 44 skipped. The skipped ones need
`TEST_DATABASE_URL`. `.github/workflows/deploy.yml` is disabled, so nothing runs tests on push.

## 1. What the code says differently

| # | The plan says | The code says | Effect |
|---|---|---|---|
| A | Only complaints and chases are lost in the quiet window | **Everything** is: a new subject too. `OrchestratorService.process` returns `silentAfterContact` before the classifier runs, so a job application sent 2 hours after a Sales reply gets no reply and no forward | Item 1 must also cover new subjects |
| B | Compliance = Internal Audit, not built | Misconduct reports already have a confidential desk, `HR_MISCONDUCT` (`misconduct-report.ts`). Unstaffed, it falls back to HR, then the General PIC | Decision 1 below: they now go to Internal Audit once that category is live |
| C | SALES replies never read the SALES template | True during intake. But a complaint or a flagged SALES message skips intake (`intakeBypass`) and **does** use the template and tone | Do not remove those fields |
| D | SALES replies come from the intake prompt | Only when `SALES_INTAKE_REPLY_MODE=llm`. The default, `template`, sends the editable intake texts word for word | Check the production value first |
| E | 3 database constraints, about 44 files | 5 category checks in 4 tables (`pic_contacts`, `message_categorizations`, `label_corrections` x2, `admin_users.departments`), 48 non-test files | Item 2 is slightly larger |
| F | A new category passes an evaluation on past messages | The evaluation set is only approved label corrections. A new category has none, so the run says nothing about it | The gate needs its own test messages (section 4) |
| G | (not mentioned) | `categoryOfRoutingKey` takes the text before the first `_`, so `INTERNAL_AUDIT` is read as `INTERNAL` and matches nothing | Fix in item 2, before the first new category |
| H | A complaint raises an alert | Existing alerts are system alarms with thresholds, and `ALERTS_ENABLED` defaults to `false` | Item 1 needs its own per-conversation alert |

## 2. PICs: only Internal Audit for now

| Need | Today |
|---|---|
| Add a PIC later for any existing team | Works: Settings -> PIC registry, effective immediately |
| Switch one PIC on or off | Works: `active` on each PIC |
| Switch a product team on or off | Works: `active` on the product group, after Publish |
| Add a team for a **new category** | Not possible until item 2 |
| Say "this team uses Sales Umum on purpose" | Missing. Add it in item 2, so the no-PIC warning shows only real gaps |

Item 4 therefore no longer blocks anything. The 9 product teams keep going to Sales Umum.

## 3. Changed order

Items 16 and 10 move from wave 2 to wave 1. They edit the same session rules as item 1
(`conversation-session.service.ts`, `conversation-rules.ts`) and do not need editable categories, so
doing them later means changing and retesting the riskiest code twice. Item 6 moves up because it is small.

| Wave | Items | Done when |
|---|---|---|
| 1a Stop the leak | 1; Internal Audit PIC (after decision 1) | The 20 Dec case, replayed in the playground, gets a reply, a forward and an alert |
| 1b Conversation life | 16, 10, session windows in Settings | A customer returning on day 29 keeps context, on day 31 does not |
| 1c Small items | 6, 12, SALES wording (C, D) | Full number in inbox and lists; Clear chats keeps contacts |
| 2a Categories as data | 2, no change in behaviour | The six categories behave as before, all tests pass |
| 2b New settings | 2 (settings per category), 8, 14 | Internal Audit is created from the dashboard, with no deploy |
| 2c Built on 2b | 15, 5, 9 | A second category can have its own checklist |
| 3 Visibility | 7, 11 | Bulk export runs in the background and is audited |
| 4 Email | 3 | Matches n8n during the parallel run |

Item 13 is already built. Each wave ships separately, using a new migration (next is `033`; never edit an old one).

## 4. Work per item

### Item 1: quiet window

**Built (2026-12-22).** Ordinary new details about the same subject are answered and forwarded to the
same PIC, without an alert (decision 2). Alerts live in `conversation_alerts`
(migration `030`); the email carries no customer name, number or text. The rule is `quietStep` in
`conversation-rules.ts`.

In `CONTACT_SENT`, classify every message, then:

| Message | Reply | Forward | Alert |
|---|---|---|---|
| Thanks, "ok", greeting, spam, OTP | No | No | No |
| Complaint or any warning label | Yes | Same PIC as before | Yes |
| Different subject | Normal path in a new conversation | Normal path | No |
| Same subject, new details or a question | Yes | Same PIC (decision 2) | No |
| Classifier failed | No | Same PIC | Yes |

- `changesMatter` must accept `CONTACT_SENT`. Misconduct reports keep their own desk.
- Do not repeat the PIC contact on every reply. Keep all reply bans, including no admission of fault.
- The window counts from the last message, not from the handover.
- Alert: email to the Settings alert list plus a row in Overview "Needs attention", one per
  conversation per hour. The dashboard row must not depend on `ALERTS_ENABLED`.
- Update the playground simulation and `conversation-rules.equivalence.spec.ts` in the same change.
- Cost: one classifier call for each quiet-window message, where today there is none.
- Limit: the bot cannot see what a PIC writes from their own phone, so it may answer after they did.

### Item 16: returning customer, 30 days

**Built (2026-12-22).** `carried-context.ts` holds the rule. The 30 days count from the last message,
which is what the customer remembers, not from the closing date. A returning customer goes back to the
same PIC when that PIC is still active on the same desk. The inbox shows earlier conversations above
the current one. In the default `template` reply mode the bot does not word a question about the
earlier details: they inform the classifier, the PIC choice, the forward note and the dashboard.

- When a conversation starts, copy category, desk, PIC, collected details and closing date from the
  contact's last conversation into `conversation_state.carried`, if it closed within 30 days.
- The bot uses carried details as background and confirms them. It does not prefill the checklist:
  an old quantity must not end up on a new order.
- Never carry anything out of a misconduct or Internal Audit conversation into another department.
- The joined thread must apply department scope to **each** conversation in it. Otherwise a
  Sales-only user could read the same customer's HR messages.

### Item 10: taken-over chats

**Built (2026-12-22)**, with the forward and the alert below. If the forward fails, the chat stays open
and the next sweep tries again. All three windows are in Settings -> General (super admin only).
**On the first deploy, every take over older than the window closes on the next sweep** and its
unanswered messages are emailed to PICs: review the "Taken over" list before deploying.

- The sweeper closes a chat 24 h after the last staff message, or after the takeover if staff never wrote.
- **Risk in the decision as written:** if the customer wrote last, closing silently repeats the 20 Dec
  failure. On closing such a chat, forward the unanswered messages to the PIC and raise the item 1 alert.

### Items 6, 12 and SALES wording

**Built (2026-12-22).** Delivery errors shown in the dashboard stay masked, like the logs.

- 6: return the full name and number from `conversation-history.service.ts`. Keep masking in server
  logs and in label examples, which are sent to the model.
- 12: "Clear chats" beside Reset. Browser storage only.
- SALES wording: in `llm` mode, add the SALES tone and template to `intakeSystemPrompt`. In both modes,
  label the fields with when they apply.

### Item 2: editable categories

- **A `message_categories` table holds identity only**: code, name, archived. Everything that changes
  behaviour (definition, reply, forward, reply mode, checklist, Resolved, PIC team) stays in the
  versioned policy. If it sat in the table, edits would skip Draft, Publish and Rollback.
- Replace the 5 database checks with references to the table. `admin_users.departments` is an array,
  so it needs a trigger or a check in the API.
- Each policy version is validated against its own category list, so old versions can still be restored.
- `SALES`, `HR` and `OTHERS` cannot be archived: code depends on them (intake, misconduct, fallback).
- Safety floor stays in code. New categories start with auto-reply off.
- Publish is blocked when a category has no definition or examples, and warns when it has no PIC.
- Publish gate: at least 10 test messages written for the new category, plus the existing
  corrections, with no drop in the other categories. The number 10 is a starting guess.

### Items 8 and 14: Internal Audit and Resolved

**Built (2026-12-22), migration `031`.** Two switches per category in Category routing, "Confidential"
and "Resolved button", both off until published. Internal Audit was set up this way in the local app.

- Whether a category is confidential is read from the database, not from the policy version. A rollback
  or a fallback to the YAML rules therefore never opens one; only publishing the switch off does.
- Its messages go out without the CC and BCC copies, and the alert email names no customer.
- An account without a department limit now sees everything **except** confidential categories. Give it
  the department by name, which also limits it to the departments it has been given.
- Knowledge documents and the PIC registry are not hidden: they hold no customer messages.
- Closed is counted by the time it closed, from this migration on. Older sessions have no closing time.
- Misconduct reports go to Internal Audit from the moment its category is published and active (decision 1,
  answered 2026-12-22). Until then, and if it is archived, they go to `HR_MISCONDUCT` as before.

- Create Internal Audit from the dashboard as the real test of item 2.
- With no active Internal Audit PIC, raise an alert. Do not fall back to HR or the General PIC: a
  report could reach the person it is about.
- Conversations are visible only to accounts with the Internal Audit department, and to super admins.
  Today an admin with no department limit sees everything, so this needs a specific rule.
- Resolved stores who and when, is separate from Closed, and is undone if the customer writes again.

### Items 15, 5, 9, 7, 11

**Item 15 built (2026-12-22), no migration.** In Category routing every category except SALES and Others
has a card "Questions before forwarding". The questions live in the policy document
`sales_intake.checklists`, so they are drafted, published and rolled back like every other rule.

- `conversation_state.intake.category` says whose checklist runs; without it the intake is SALES.
- Questions go out as written, also when `SALES_INTAKE_REPLY_MODE` is `llm`. The limits (question
  turns, hours of silence) are shared with SALES.
- A complaint or a message with a warning label is forwarded at once. The auto-reply and forwarding
  must be on, and the closing line gives the PIC's contact only if the category shares it.
- When it hands over, the files sent earlier go along, because a CV or price list comes first.
- A checklist switched off while a customer is answering: the next message is forwarded the ordinary way,
  or the sweeper hands over.

- 15 (original note): generalise `SalesIntakeService` to read a checklist per category. The status `INTAKE` currently
  implies SALES in `changesMatter` and in the report SQL; store the category in the intake state first.
**Items 5 and 9 built (2026-12-22), migration `032`.** Label corrections has a tab "Monthly review"
(super admin). After a month ends (Jakarta time) the worker's `monthly-review` job makes it once:

- Others by reason against the month before, counted like Reporting.
- What kept coming back in Others: one model call over at most 150 masked messages, groups of three or
  more, each marked as a possible new category or as one an existing category should have taken. Only
  counts and conversation ids are stored; the examples are read live, so a cleared chat leaves it too.
- One evaluation of the live policy, skipped when neither the policy nor a correction changed since the
  last run. At most 500 model calls; `MONTHLY_EVALUATION_ENABLED=false` switches it off.
- Nobody is notified: the tab shows "to review". A person still publishes every change.

**Item 7 built (2026-12-22), dashboard only.** In the thread, deliveries and system messages are thin
dividers; sender, label and delivery status share one line, and "Resend forward" sits on it. A forward that
failed still says why in red; other explanations are on hover and in Details. Settings starts with one
summary of what needs attention, each line opening its tab; the PIC registry no longer repeats a warning per team.

**Item 11 built (2026-12-22), migration `033`.** Settings has a tab "Exports", super admin only.

- Filters: first and last day (Jakarta, by when a conversation started) and categories. Whole conversations go
  in: one sheet with a row per conversation, one with every message.
- Confidential categories and misconduct reports are left out, and counted, unless switched on.
- At most 5,000 conversations or 50,000 messages; more is refused, never cut. One export runs at a time, in the
  API process, streamed in batches (measured at the limit: 6 seconds, longest pause of the process 86 ms).
- Only the person who asked can download it, for 24 hours. The `bulk_exports` row stays as the audit record, and
  every conversation in the file gets its own `conversation_exports` row.
- The same migration adds the missing index on messages by conversation, which also speeds up opening a thread.

### Item 3: email

- **Built 2026-12-22, off by default** (migration `034`): `docs/EMAIL-CHANNEL-PLAN.md` says how it works, which defaults
  were chosen for the four open decisions, and what is still to do before it may answer anyone.
- Follows the rules of the n8n workflow since the revision of the same day; admins change them in Settings.
- Tested against a simulated Gmail and a real Postgres only. No real mailbox and no live model has been tried.
- The n8n tracker defect (threads opened by message id) is live now and wave 4 is far away. Fix it in n8n.

## 5. Checks for every wave

1. `pnpm rules:validate`, `pnpm test`, `pnpm build`.
2. The skipped tests with `TEST_DATABASE_URL` against a throwaway Postgres, for any SQL or migration.
3. The scenario in the playground, which sends nothing.
4. Live try-out with testing mode on and our own numbers only.

## 6. Decisions needed

| # | Question | Recommendation | Blocks |
|---|---|---|---|
| 1 | Do employee misconduct reports go to Internal Audit instead of HR? | **Answered 2026-12-22: yes, built.** HR may be the subject of a report | Going live: publish `INTERNAL_AUDIT` as confidential, with an active PIC |
| 2 | In the quiet window, are ordinary new details also forwarded to the PIC? The decision covers only complaints and chases | **Built 2026-12-22 as recommended:** yes, without an alert. Otherwise the bot acknowledges "make it 500 units" and no one at Integra is told | Item 1 |

Also needed: the Internal Audit PIC's name, WhatsApp number and email (email is required, forwards go
by email), and the production values of `SALES_INTAKE_REPLY_MODE`, `ALERTS_ENABLED` and
`FOLLOW_UP_REDIRECT_HOURS`.

Settled: 30 days of context; only Internal Audit gets a PIC now.
