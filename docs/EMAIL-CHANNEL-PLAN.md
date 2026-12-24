# Email channel (Phase 2, item 3)

Status: built 2026-12-22, **off by default**. It is meant to replace the n8n email workflow. It was tested against a
simulated Gmail and a real Postgres. It has not read a real mailbox, sent a real mail or run with a live model.

**What this rests on.** The code of this repository and, since the revision below, an export of the n8n workflow
itself. Its rules are the shipped email rules; its internal addresses are not in this repository and have to be entered
in Settings.

## The biggest risk

Not reading mail, but answering the wrong mail. On WhatsApp every inbound message is a customer. A shared
mailbox also gets newsletters, bounces, out-of-office replies, invoices and colleagues. An automatic answer to
another automatic answer can loop without end. So the bot starts by reading only, and sending comes last.

## Email rules, taken from n8n and changed in Settings

Email no longer follows the WhatsApp question flow. Settings, Email channel, Email rules holds everything below, for a
super admin or rule editor; a change applies to the next mail and "Restore original rules" goes back. "Try an email"
runs a mail through the saved rules without storing or sending anything.

| Rule | Shipped value |
| --- | --- |
| Language | Indonesian mail in Indonesian, every other language in English. The detected language is still recorded. WhatsApp is unchanged |
| Sales | Asks for everything that is missing in one mail (item, material, volume, certification, market, MOQ, lead time), at most 3 answers, then forwards |
| Silence | After 24 hours without an answer, what was collected goes to the PIC |
| Complaint about goods | Forwarded with the first mail; the one answer asks for the six claim details |
| Supplier, jobs, HR | One answer per thread and forwarded at once. Later mail in the thread is forwarded without an answer |
| Projects | To the team "Proyek (dari email)" (`SALES_PROJECT`); without a PIC there, the general Sales PIC |
| CC | The team's list, the PIC and the general list, visible to the customer. Never on misconduct reports or privacy matters |
| A colleague in the thread | The assistant stops; new mail still goes to the PIC |
| Wording | The AI writes; an answer that breaks a rule is replaced by fixed text |

Every address in a CC list or PIC entry counts as a colleague, whatever its domain. Settings warns when such a domain is
missing from the staff domains: other colleagues there would be answered as customers.

The dashboard shows email the way Gmail does: one line per thread, then the mails under each other, with To and Cc, the
quoted text behind "…" and the reply under the last mail. Bold means the customer wrote last.

## What already fits

- Categories, policies, PICs, forwarding by email, checklists, reports, exports and take-over do not depend
  on the channel in their rules. The tables carry a `channel` column.
- Replies to customers leave from three places only, all in `channel-message.service.ts` (`gateway.send`).
- The Google connection in Settings already asks for `https://mail.google.com/`, which includes reading.

## What does not fit

| WhatsApp today | Email |
| --- | --- |
| One open conversation per customer | A person can have several threads at once, about different matters |
| A customer is a phone number | An address, and the same person may also be on WhatsApp |
| Short messages, joined when sent in a burst | Long text with quoted history and a signature |
| One recipient | To, CC, and colleagues who join later |
| Staff answer from the dashboard | Staff also answer from Gmail |
| Pushed by the gateway | Has to be fetched |
| 24-hour windows | Replies after days are normal |

## Design

**1. Fetching.** The worker asks the API every minute to read new mail with the Gmail API's history list, starting
from a stored position; if Google no longer knows the position, a dated search fills the gap. Polling needs no public
endpoint and no Pub/Sub. Each message is stored once by its Gmail message id.

**2. Threads.** One Gmail thread is one conversation at a time, found by thread id, never by sender. Open conversations
are already looked up by contact and `external_session_id`, so the thread id can take that column's place for email. A mail in a thread
whose conversation is closed opens a new one in the same thread, with the carried context of item 16.

**3. What the bot leaves alone.** Decided before the classifier, stored with the reason, never answered:
own addresses and staff domains; `Auto-Submitted`, `Precedence: bulk`, `List-Id`, bounces and no-reply senders;
spam; threads where the customer is only in CC. As a last guard, a limit of automatic replies per thread per day.

**4. Text.** The newest part is separated from quoted history and signature. The classifier reads the newest part and the
subject; the dashboard shows it with "Show quoted text". If separation is unsure, the whole text is kept.

**5. Attachments.** Not copied. They stay in Gmail and are fetched when a forward is sent, with the same size limits as
WhatsApp files. The dashboard shows their names only. A file deleted from Gmail before the forward cannot be sent; the
forward then names it.

**6. Replying.** A small interface with two implementations, the WhatsApp gateway and Gmail, chosen by the conversation's
channel. Replies stay in the thread (`In-Reply-To`, `References`, same subject) and go to the sender, with the copies the email rules set.
The policy texts are shared with WhatsApp; code adds a greeting and closing in the customer's language, and the prompts say
"email" where they said "WhatsApp". A policy text that itself mentions WhatsApp is not changed: check those before going live.

**7. Staff who answer in Gmail.** Sent mail in a known thread is read too. A reply that the bot did not send is stored as an
agent reply and takes the conversation over, so the bot stops. This only sees mail sent from the connected mailbox.
A PIC who answers from their own inbox stays invisible unless they keep the mailbox in CC.

**8. PIC forwards.** Forwards leave from the same kind of account. Mail that the bot itself sent is recognised by its
Message-ID and skipped, or it would read its own forwards.

## Where it lives

| Part | Code |
| --- | --- |
| Reading the mailbox, once a minute | `apps/api/src/email/email-sync.service.ts`, worker job `email-fetch` |
| Mail to text, filters, permission | `mail-message.ts`, `mail-split.ts`, `mail-verdict.ts`, `email-policy.ts` in the same folder |
| The email rules, their wording and the turn | `email-rules.ts`, `email-wording.ts`, `orchestrator/email-turn.service.ts` |
| The preview | `email-preview.service.ts` |
| Inbox and thread | `apps/web/src/pages/inbox/mail-list.tsx`, `mail-pane.tsx`; rules in `pages/settings/email-rules-card.tsx` |
| Storing, answering, take-over | `acceptEmail`, `recordStaffEmail`, `deliver` in `channel-message.service.ts`; `email-reply.service.ts` |
| Settings | `email-channel.controller.ts`, dashboard Settings, Email channel |

What it may do is one setting with three modes. **Off**: the mailbox is not read. **Read only**: mail is classified and
each message keeps what would have been sent. **Live**: sends, but only for categories set to "Forward" or "Forward and
reply". Testing mode lists WhatsApp numbers, so while it is on, email sends nothing at all. Switching on starts from that
moment; older mail is never picked up. Limits: 5 automatic replies per conversation and 10 per sender per day, after
which the PIC still gets the mail.

## Defaults chosen for the open decisions

| # | Question | Built as | To change it |
| --- | --- | --- | --- |
| 1 | Which mailbox? | A second connection, separate from the account that sends forwards. One account may do both (2026-12-24, the user's choice); Settings then says who can read the forwards | Connect another account |
| 2 | Which domains are staff? | The domains of the connected accounts, until a list is saved | Settings, Email channel |
| 3 | May a PIC answer from their own inbox? | Yes, with the mailbox in CC; the button in the forward adds it. Without CC the platform does not know | A rule for the PICs |
| 4 | One mail about several departments? | One PIC, as on WhatsApp | Code |

## Going live, step by step

| Step | Content | Done when |
| --- | --- | --- |
| 0 | Enter the CC addresses, the staff domains and the project PIC in Settings; collect 100 real mails, anonymised | The rules in Settings match what n8n does today |
| 1 | Google Workspace allows the app; connect the mailbox; confirm the staff domains | Settings shows it connected |
| 2 | "Read only" on the real mailbox | On the 100 mails, no automatic mail is taken for a customer |
| 3 | Parallel run: n8n answers, the platform records what it would have done, per message. There is no page that compares the two | 2 to 4 weeks; every difference explained |
| 4 | Forward to PICs, then replies, switched on per category in Category routing | One category at a time, starting with a low-volume one |
| 5 | n8n off, kept exportable for a month | No category left on n8n |

During step 3 only one system may answer. n8n keeps its own mark on mail; the platform changes no labels.

## Out of scope

Joining a person's email and WhatsApp into one contact, sending new mail from the dashboard, several mailboxes, HTML editing.

## Verified in Google's documentation, 2026-12-22

- A history position is typically valid for at least a week, but can be only hours; a 404 means a full search is needed
  ([sync guide](https://developers.google.com/workspace/gmail/api/guides/sync)). The search by date covers it.
- 6,000 quota units per user per minute; reading one mail costs 60, listing 5, history 2
  ([quotas](https://developers.google.com/workspace/gmail/api/guides/quotas)). One run reads at most 50 mails.

## Not verified

- Whether the Google Workspace admin allows this app to read mail. The scope is already requested, but the policy may differ.
- How well the filters and the separation of quoted text do on Integra's real mail. That is what "Read only" is for.
- Daily mail volume, which decides the model cost.
