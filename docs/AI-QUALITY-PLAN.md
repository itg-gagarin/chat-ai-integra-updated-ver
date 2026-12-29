# Plan: better AI replies

Written 2026-12-24 from the export of all conversations: 322 conversations, 1,570 messages, 15 October to
24 December 2026. Every conversation was read. No customer is named here. Steps 1 to 5 are built, see "What is
built" below; the numbers in the table are from before that.

## Result in short

The AI sorts most messages correctly. Customers are let down after that: replies that never arrived, and
promises that somebody will call. Better wording alone would not fix either.

| Measure | Now | Proposed target |
|---|---|---|
| Replies that failed to send | 56 of 455 (12%) | Under 1%, noticed within 15 minutes |
| Conversations with neither a delivered reply nor a forward because sending failed | 14 | 0 |
| Conversations where the customer says nobody contacted them | at least 8 | 0 older than one working day |
| Customers who ask for a phone number or a name after the reply | at least 17 | Under 5 for the same volume |
| Clearly wrong category, outside Others | 9 of 222 (4%) | Under 3% |
| Clearly wrong category, inside Others | about 12 of 100 | Under 5% |
| Sales enquiries handed over with 2 details or fewer | 25 of 40 | Under half |

The wrong-category counts are one reader's judgement. The departments should confirm them (step 5).

## What goes wrong

**1. Sending stopped twice and nobody was told.** 8 Nov 11:08 to 9 Nov 14:29, and 7 Dec 16:32 to 11 Dec
09:46: 53 of the 56 failures. The gateway refused or was down; the export does not say which. Still open in the code:

- No alarm watches failed replies. The nearest one needs 3 failed jobs within 15 minutes, which a quiet day never
  reaches, and alarm emails are off unless `ALERTS_ENABLED=true`.
- A failed reply is retried for a short time and then never again. There is no button to resend a reply.
- When the reply fails, the conversation does not move on, so the sweep that hands over silent enquiries never
  sees it. Four Sales enquiries from 8 and 9 December reached nobody.

**2. The bot promises follow-up that customers say never came.** 327 of 455 replies say a team will follow up.
One tender for hotel doors was sent on 12 November; the customer wrote again on 23 November and 20 December, still
unanswered. A European importer who was in Surabaya for two nights asked to meet and got no further reply.
The export cannot show what a PIC sent from their own phone or mailbox, so some may have been answered.

**3. Real questions get the same receipt.** The bot may not answer anything, so "do you export to the US",
"is there an office in Jakarta" and "how long does selection take" all get "the team will confirm". All JOB replies
are nearly one text.

**4. Buyers sent to the wrong team.** Mostly buyers read as sellers: a trading company that needs about 800 m3 of
plywood a month, a foreign purchasing department looking for plywood, and a contractor asking for solid doors all
went to Purchasing. Some subjects have no owner at all: vendors asking about an unpaid invoice (asked "which product
are you looking for?"), buyers of wood waste, and buyers of used equipment.

**5. Smaller faults.**

- A CV sent without text goes to Others, even though the system already recognises it as a CV. The customer is asked what they need, sometimes
  right after saying they are applying.
- An unclear message is held back while the bot asks what is meant. If the customer does not answer, nobody is told.
- Offers to Integra were answered "Integra does not provide that item".
- Twice the bot confirmed that an email had arrived. It cannot see that.
- The volume question asks for containers from buyers who think in pieces.
- An English conversation switched to Indonesian after the customer sent a file.
- Staff tests and internal chats count as customers. One "Sales" conversation is staff exchanging drawings.

## Already fixed, needs watching

Questions sent after the PIC's contact used to be ignored: 32 conversations. Since the release of
22 December they are answered and forwarded, and the three newest conversations show it working. The
answer is still generic: "who should I address this to?" got "the team will contact you".

Also changed since most of these conversations: a question is asked at most twice, complaints in the quiet window
raise an alert, and staff reports go to HR or Internal Audit. These are not proven on real chats yet.

## The plan

### Step 1. No customer is lost (first)

- Alarm on failed replies: 3 in a row, or any reply still unsent after 15 minutes. Shown on Overview and emailed.
- Keep an unsent reply and send it when the gateway is back, if it is under 12 hours old. Older ones go to the PIC.
- Forward to the PIC even when the reply to the customer fails.
- An unclear message with no answer after 2 hours goes to the General PIC. Bare greetings stay out.
- A list of the conversations from the two outages that still need a person.

Risk: resending could send a message twice if the gateway delivered it but reported an error. Each reply keeps its
own key, but whether the gateway honours it needs checking.

### Step 2. Promises are kept

- Turn on the existing "Resolved" button for Sales, then for the others.
- A reminder to the PIC after one working day without Resolved, and to the department admin after two.
- A customer who writes "nobody contacted me" goes to the PIC marked urgent, with the date of the first message.
- Overview shows open enquiries by age for each department.
- The bot says the team "has received" the message. It says "will contact you" only for departments that use Resolved.

Risk: this works only if PICs press the button. Without that, the reminders become noise.

### Step 3. The right team

- Add rules and examples: a purchasing department looking for a supplier, a reseller, or a trader with a monthly
  volume is a buyer. An offer to Integra is never declined.
- A CV without text goes to JOB. Other files without text take the subject of the conversation they belong to.
- Give an owner to vendor invoices, wood waste and used equipment.
- Mark staff numbers so that they are left out of the reports and never forwarded.

### Step 4. Answers that help

- A short list of approved facts for each department, for example: products made, products not made, export
  countries, showroom, catalogue link, how to apply, internship periods. The bot may state only what is on the list.
  Price, stock, delivery time, certificates and anything about an employee stay forbidden.
- Answer the question first, then ask at most one question.
- When a buyer only asks for a catalogue or price, hand over at once as now, then ask one useful question (quantity
  or destination). The answer goes to the same PIC.
- Ask for volume in the buyer's own unit. Accept "not sure yet" the first time.
- Say who to address, or give a department WhatsApp number, if the department agrees.
- Never confirm that an email arrived. Keep the language of the conversation when a file arrives.

Risk: a wrong fact on the list is repeated to everybody. Each list needs one named owner and a review date.

### Step 5. Prove it

- Correct about 60 real conversations on the Label corrections page, including every wrong one found here. They
  become examples for the AI and the test set for Evaluation.
- Add a reply test: about 40 anonymised situations with what a good reply must and must not do. Run it before every
  change of rules, prompt or model.
- Compare a newer AI model on the same two tests before switching. Without them a switch is a guess.
- Repeat this export at the end of January and fill in the table at the top again.

Steps 1 and 3 can be built without waiting for the departments, apart from the owners in step 3. Steps 2 and 4 need them.

## What is built (2026-12-24)

| Step | In the platform | Still needs a person |
|---|---|---|
| 1 | A reply that could not be sent is kept and sent for 12 hours, then the PIC is asked to write. Alarm, "Never answered" list, unclear chats forwarded after 2 hours | `ALERTS_ENABLED=true` and recipients |
| 2 | Resolved on for Sales. Reminder mails (Settings, General), "Not resolved yet" on Overview, `[MENDESAK]` for a customer nobody contacted, no promise of contact where Resolved is off | PICs press Resolved, so they need a login |
| 3 | Buyer rules and examples, CV without text to JOB, new categories Finance and Waste and used equipment, staff numbers (Settings, General) | A PIC for the two new categories; until then the General PIC gets them |
| 4 | Approved facts per department (Reply tab), one question with a catalogue or price handover, any unit, "not sure yet" accepted, no confirmed email arrivals | The facts themselves, with an owner and a review date |
| 5 | 40 invented situations in `apps/api/src/reply-test`, run with `pnpm --filter @integra/api eval:replies [--model X]` | About 60 corrected labels, and a run with the real AI key |

The rule changes of steps 2 to 4 publish themselves once, when the new version first starts
(`apps/api/src/rules/quality-setup.ts`): a version of its own in the history, which can be rolled back.
Reminders know weekends, not public holidays. Only enquiries forwarded after the update are counted.
Not built: a shared Sales WhatsApp number (decision 4), because nobody has named one.

## Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| 1 | CV without text to JOB? | Yes |
| 2 | Who handles vendor invoices, wood waste and used equipment? | Finance for invoices; one named person for the other two |
| 3 | After how long is a PIC reminded? | One working day |
| 4 | May customers get a WhatsApp number for Sales? | Yes, one shared Sales number, not a personal one |
| 5 | Who approves the facts of each department? | The department admin |

## Check by hand now

- One supplier reported that mail to the Purchasing address came back as undeliverable (5 November). The bot still
  gives that address out. Send a test mail from outside the company.
- Set `ALERTS_ENABLED=true` on the server and add recipients under Settings -> Email sender.
- Passwords and keys were typed into some chats. Change them if that has not been done.

## Replay of the real conversations (2026-12-24)

The exported conversations were answered again by this version, outside production. What it changed:

- The "we do not supply that item" line is only for people who want to buy something else. Students, clinics,
  vendors and long proposals reach a department or the General PIC (`quality-setup.ts`, `explainsItself`).
- The answers end (2026-12-29): after a PIC has the matter the assistant answers twice at most, the second time with
  the contact, then stays silent while messages still reach the PIC. The careers link goes out once, an applicant's or
  vendor's repeated "belum ada kabar" is emailed to the PIC once, and "halo" is greeted twice per conversation.
- In the quiet window after the PIC's contact (`channels/quiet-follow-up.ts`): "baik pak" is filed, a series of
  files is acknowledged once an hour, and a customer who asks for a number is given the same PIC's contact again.
- "Loker", used heavy equipment, fuel, rented photocopiers and messages for a named employee have examples.
- Replies no longer say "secara manual", refuse a contact, or promise confidentiality.
- When the classifier is down, the reply is in the customer's language.

## Topics, names and files (2026-12-24)

- Conversations without a topic get one in the background (`reporting/topic-sorter.service.ts`, 40 a minute, the
  last 90 days). An edited topic list is applied to those still without one. No category changes and nothing is sent.
- Names come from the gateway's customer list (`channels/contact-names.service.ts`): `GET /public/customers/{number}`,
  read only, with the key messages are sent with. A name already there is kept.
