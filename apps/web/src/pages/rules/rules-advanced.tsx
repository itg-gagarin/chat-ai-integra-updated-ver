import { Forward, MessageSquareReply } from 'lucide-react';
import { Alert, Card, Collapsible, StatusPill, Toggle } from '../../components';
import { PaneCaption, Problem, matcher } from './rules-shared';
import { TechnicalSources } from './rules-overview';
import type { RulesPolicy } from './use-rules-policy';

/**
 * The OTHERS reasons whose forward to the General PIC can be switched. Shipped off for greetings,
 * unplaceable messages, spam and OTPs (2026-10-20); a bare file is not listed because it always goes.
 */
const OTHERS_FORWARD_SWITCHES: Array<[string, string, string]> = [
  ['out_of_scope', 'Request outside the product line', 'For example mattresses, sweets, logs. The sender already got a polite refusal; forwarding it tells Sales which requests cannot be served.'],
  ['greeting', 'Greetings and replies with no content', 'Hello, okay, sure, thank you, stickers, test messages. A bare greeting is still answered when the greeting reply switch is on.'],
  ['unclear', 'Message that cannot be placed', 'A message the AI cannot make sense of at all. When the request for details is on, the sender is asked what they need, at most twice by default, and the next unplaceable message goes to the General PIC whatever this switch says.'],
  ['spam', 'Spam and promotions', 'Loan promotions, broadcasts, wrong numbers, software offers, agencies, consultants, loans, insurance, investment.'],
  ['admin', 'Automated messages', 'OTPs, payment notifications, shipping receipts, system notices.'],
];

const SCOPE_LABEL: Record<string, string> = {
  routing: 'Forwarding', response_policy: 'Reply content', fallback: 'When the AI is unsure',
  pic: 'PIC selection', product_routing: 'Product routing', sales_intake: 'Sales intake',
};

const FAILURE_BRANCHES = [
  'The AI is unsure (low confidence)',
  'The AI provider cannot be reached',
  'The AI answer is not in the expected format',
];

/**
 * Everything that is either rarely changed or cannot be changed at all.
 *
 * Split three ways deliberately: what you can change, what the system protects, and the technical
 * status of the rule files. The locked invariants are one sentence with the detail a click away.
 */
export function RulesAdvanced({ policy: state }: { policy: RulesPolicy }) {
  const { policy, update, capabilities, draft, overview, issues } = state;
  const problem = matcher(issues, 'fallback');
  const routingProblem = matcher(issues, 'routing');
  const readOnly = !capabilities.edit || !draft;
  if (!policy || !overview) return null;

  const byScope = new Map<string, typeof overview.locked_invariants>();
  for (const invariant of overview.locked_invariants) {
    byScope.set(invariant.scope, [...(byScope.get(invariant.scope) ?? []), invariant]);
  }

  return <div className="flex flex-col gap-4">
    <PaneCaption>What happens when the AI is unsure, plus the system&apos;s fixed protections and the technical status of the rules.</PaneCaption>

    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Replies to Others messages" icon={MessageSquareReply} subtitle="The only fallback replies you can change">
        <div className="flex flex-col gap-4">
          <div>
            <Toggle checked={policy.fallback.others_auto_ack} disabled={readOnly}
              label="Send a short reply to Others messages"
              hint="Only for the reasons that may get a reply. Spam, greetings and automated messages are never answered. Whether the message is forwarded is set separately below."
              onChange={(next) => update((draftPolicy) => { draftPolicy.fallback.others_auto_ack = next; })} />
            <Problem messages={problem('others_auto_ack')} />
          </div>
          <div>
            <Toggle checked={policy.routing.others_replies.unclear} disabled={readOnly}
              label="Ask for details when a message cannot be placed"
              hint="When the AI cannot tell the category, the sender is asked to explain what they need. Without it the message gets silence, although a buyer who writes too little lands here too. On by default. Switch it off if this reply keeps answering spam that was not recognised as spam, since this reason catches everything else. The text is in Categories, under Others."
              onChange={(next) => update((draftPolicy) => { draftPolicy.routing.others_replies.unclear = next; })} />
            <Problem messages={routingProblem('others_replies.unclear')} />
          </div>
          <div>
            <Toggle checked={policy.routing.salutation_reply} disabled={readOnly}
              label="Answer a greeting sent with nothing else"
              hint="When the sender only greets (hello, good morning, assalamualaikum) and writes nothing else for 25 seconds, the AI returns the greeting. Thank-you, okay and the like still get no reply. The text is in Categories, under Others."
              onChange={(next) => update((draftPolicy) => { draftPolicy.routing.salutation_reply = next; })} />
            <Problem messages={routingProblem('salutation_reply')} />
          </div>
        </div>
      </Card>

      <Card title="Forwarding Others messages to the PIC" icon={Forward}
        subtitle="Which reasons reach the General PIC. A message that is not forwarded stays in Conversations as WITHHELD and can be forwarded by hand with Resend.">
        <div className="flex flex-col gap-4">
          {OTHERS_FORWARD_SWITCHES.map(([reason, label, hint]) => <div key={reason}>
            <Toggle checked={policy.routing.others_forwards[reason] !== false} disabled={readOnly} label={label} hint={hint}
              onChange={(next) => update((draftPolicy) => { draftPolicy.routing.others_forwards = { ...draftPolicy.routing.others_forwards, [reason]: next }; })} />
            <Problem messages={routingProblem(`others_forwards.${reason}`)} />
          </div>)}
          <Toggle checked disabled label="Attachment without a caption"
            hint="Always forwarded and cannot be switched off: nobody has read the file yet, and it could be a CV or a PO." onChange={() => undefined} />
          <Alert tone="info" title="Always forwarded, whatever the switches">
            Messages with a warning label or a complaint, messages with an attachment, messages the AI guessed as a
            business category but was unsure about, and messages that failed to classify because of a system fault.
          </Alert>
        </div>
      </Card>
    </div>

    <Collapsible id="rules-locked" tone="locked"
      title="Fixed system protections"
      summary={`${overview.locked_invariants.length} protections are run by the system and cannot be switched off from this page. Among them: no message is dropped, the AI never makes up a phone number, and every failure falls back to a general team that has someone on it.`}>
      <div className="flex flex-col gap-4">
        {[...byScope.entries()].map(([scope, invariants]) => <div key={scope}>
          <div className="text-label text-muted">{SCOPE_LABEL[scope] ?? scope}</div>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0">
            {invariants.map((invariant) => <li key={invariant.id} className="flex gap-2 text-body leading-[1.5] text-ink">
              <span aria-hidden="true" className="mt-2 h-1 w-1 shrink-0 rounded-full bg-status-amber" />
              <span>{invariant.label_en || invariant.label_id}</span>
            </li>)}
          </ul>
        </div>)}
      </div>
    </Collapsible>

    <Collapsible id="rules-fallback-branches"
      title="What happens when the AI fails"
      summary="All three cases are treated the same: recorded as Others, flagged for review, not replied to, and still forwarded.">
      <div className="scrollbar overflow-x-auto rounded-md border border-hairline">
        <table className="data-table min-w-[520px]">
          <caption className="sr-only">What the system does in each failure case</caption>
          <thead><tr>
            <th scope="col">Case</th><th scope="col">Category</th><th scope="col">Reply</th><th scope="col">Forward</th>
          </tr></thead>
          <tbody>{FAILURE_BRANCHES.map((label) => <tr key={label}>
            <td>{label}</td>
            <td><StatusPill tone="neutral">OTHERS</StatusPill></td>
            <td className="text-muted">No</td>
            <td><StatusPill tone="emerald">Yes</StatusPill></td>
          </tr>)}</tbody>
        </table>
      </div>
    </Collapsible>

    <Collapsible id="rules-technical-sources" title="Technical status of the rule sources"
      summary="The YAML files that are loaded, their rule kinds and a fingerprint of their contents.">
      <TechnicalSources policy={state} />
    </Collapsible>
  </div>;
}
