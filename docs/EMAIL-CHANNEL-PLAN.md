# Email channel (Phase 2, item 3)

Status: plan, 2026-12-22. Nothing here is built. It replaces the n8n email workflow.

**What this rests on.** The code of this repository, and the notes on n8n in the Phase 2 plan. The n8n
workflow itself was not read for this plan: its API refused access. Step 0 closes that gap.

## The biggest risk

Not reading mail, but answering the wrong mail. On WhatsApp every inbound message is a customer. A shared
mailbox also gets newsletters, bounces, out-of-office replies, invoices and colleagues. An automatic answer to
another automatic answer can loop without end. So the bot starts by reading only, and sending comes last.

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

**5. Attachments.** Stored through the path WhatsApp files use, with the same limits, and forwarded with the message.

**6. Replying.** A small interface with two implementations, the WhatsApp gateway and Gmail, chosen by the conversation's
channel. Replies stay in the thread (`In-Reply-To`, `References`, same subject) and go to the sender only. CC is off at first.
Email needs its own reply text per category: a greeting, a closing and no "WhatsApp" in the contact line.

**7. Staff who answer in Gmail.** Sent mail in a known thread is read too. A reply that the bot did not send is stored as an
agent reply and takes the conversation over, so the bot stops. This only sees mail sent from the connected mailbox.
A PIC who answers from their own inbox stays invisible unless they keep the mailbox in CC.

**8. PIC forwards.** Forwards leave from the same kind of account. Mail that the bot itself sent is recognised by its
Message-ID and skipped, or it would read its own forwards.

## Steps, each one releasable

| Step | Content | Done when |
| --- | --- | --- |
| 0 | Export the n8n workflow; list its rules, senders, sheets and alerts; collect 100 real mails, anonymised | You agree with the list of what must keep working |
| 1 | Channel in the code: the reply interface, conversations found by thread, no new behaviour | All existing WhatsApp tests pass unchanged |
| 2 | Read only: fetch, filter, separate, classify, show with an "Email" mark. Nothing is sent, not even to PICs | On the 100 mails, no automatic mail is taken for a customer |
| 3 | Parallel run: n8n answers, the platform records what it would have done; a page compares the two | 2 to 4 weeks; every difference explained |
| 4 | Forward to PICs, then replies, switched on per category in Category routing | One category at a time, starting with a low-volume one |
| 5 | n8n off, kept exportable for a month | No category left on n8n |

During step 3 only one system may answer. n8n keeps its own mark on mail; the platform changes no labels.

## Out of scope

Joining a person's email and WhatsApp into one contact, sending new mail from the dashboard, several mailboxes, HTML editing.

## Decisions needed before step 1

1. Which mailbox? The same account that sends PIC forwards, or a separate one for customers. A separate one is safer:
   it keeps forwards and customer mail apart.
2. Which domains count as staff, so that their mail is never answered?
3. May a PIC answer from their own inbox? If so, they must keep the mailbox in CC, or the platform will not know.
4. Should mails to several departments go to one PIC, as WhatsApp does?

## Not verified

- The Gmail API limits and how long a history position stays valid: check Google's documentation at step 1.
- Whether the Google Workspace admin allows this app to read mail. The scope is already requested, but the policy may differ.
- Daily mail volume, which decides the model cost.
