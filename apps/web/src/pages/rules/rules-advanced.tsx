import { Forward, MessageSquareReply } from 'lucide-react';
import { Card, Collapsible, StatusPill, Toggle } from '../../components';
import { EveryCategoryCard } from './rules-category-editor';
import { Problem, matcher } from './rules-shared';
import { TechnicalSources } from './rules-overview';
import type { RulesPolicy } from './use-rules-policy';
import { t } from '../../i18n/t.ts';

/**
 * The OTHERS reasons whose forward to the General PIC can be switched. Shipped off for greetings,
 * unplaceable messages, spam and OTPs (2026-10-20); a bare file is not listed because it always goes.
 */
const OTHERS_FORWARD_SWITCHES: Array<[string, string, string]> = [
  ['out_of_scope', t('Outside the product line'), ''],
  ['greeting', t('Greetings and thank-yous'), ''],
  ['unclear', t('Cannot be placed'), t('Always forwarded after two questions')],
  ['spam', t('Spam and promotions'), ''],
  ['admin', t('Automated messages'), t('OTPs, receipts, notices')],
];

const SCOPE_LABEL: Record<string, string> = {
  routing: t('Forwarding'), response_policy: t('Reply content'), fallback: t('When the AI is unsure'),
  pic: t('PIC selection'), product_routing: t('Product routing'), sales_intake: t('Sales intake'),
};

const FAILURE_BRANCHES = [
  t('The AI is unsure (low confidence)'),
  t('The AI provider cannot be reached'),
  t('The AI answer is not in the expected format'),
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

  return <div className="flex flex-col gap-6">
    <EveryCategoryCard state={state} />
    <div className="grid gap-6 xl:grid-cols-2">
      <Card title={t('Reply to Others messages')} icon={MessageSquareReply}>
        <div className="flex flex-col gap-4">
          <div>
            <Toggle checked={policy.fallback.others_auto_ack} disabled={readOnly}
              label={t('Send a short reply to Others messages')}
              onChange={(next) => update((draftPolicy) => { draftPolicy.fallback.others_auto_ack = next; })} />
            <Problem messages={problem('others_auto_ack')} />
          </div>
          <div>
            <Toggle checked={policy.routing.others_replies.unclear} disabled={readOnly}
              label={t('Ask for details when a message cannot be placed')}
              hint={t('At most twice')}
              onChange={(next) => update((draftPolicy) => { draftPolicy.routing.others_replies.unclear = next; })} />
            <Problem messages={routingProblem('others_replies.unclear')} />
          </div>
          <div>
            <Toggle checked={policy.routing.salutation_reply} disabled={readOnly}
              label={t('Answer a greeting sent with nothing else')}
              onChange={(next) => update((draftPolicy) => { draftPolicy.routing.salutation_reply = next; })} />
            <Problem messages={routingProblem('salutation_reply')} />
          </div>
        </div>
      </Card>

      <Card title={t('Forward Others messages')} icon={Forward} subtitle={t('The rest stays in Conversations')}>
        <div className="flex flex-col gap-4">
          {OTHERS_FORWARD_SWITCHES.map(([reason, label, hint]) => <div key={reason}>
            <Toggle checked={policy.routing.others_forwards[reason] !== false} disabled={readOnly} label={label} hint={hint || undefined}
              onChange={(next) => update((draftPolicy) => { draftPolicy.routing.others_forwards = { ...draftPolicy.routing.others_forwards, [reason]: next }; })} />
            <Problem messages={routingProblem(`others_forwards.${reason}`)} />
          </div>)}
          <p className="m-0 text-small text-muted">{t('Complaints, warnings and attachments are always forwarded.')}</p>
        </div>
      </Card>
    </div>

    <Collapsible id="rules-locked" tone="locked"
      title={t('Fixed system protections')}
      summary={t('{0} rules that cannot be switched off', overview.locked_invariants.length)}>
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
      title={t('What happens when the AI fails')}
      >
      <div className="scrollbar overflow-x-auto rounded-md border border-hairline">
        <table className="data-table min-w-[520px]">
          <caption className="sr-only">{t('What the system does in each failure case')}</caption>
          <thead><tr>
            <th scope="col">{t('Case')}</th><th scope="col">{t('Category')}</th><th scope="col">{t('Reply')}</th><th scope="col">{t('Forward')}</th>
          </tr></thead>
          <tbody>{FAILURE_BRANCHES.map((label) => <tr key={label}>
            <td>{label}</td>
            <td><StatusPill tone="neutral">OTHERS</StatusPill></td>
            <td className="text-muted">{t('No')}</td>
            <td><StatusPill tone="emerald">{t('Yes')}</StatusPill></td>
          </tr>)}</tbody>
        </table>
      </div>
    </Collapsible>

    <Collapsible id="rules-technical-sources" title={t('Rule files')}>
      <TechnicalSources policy={state} />
    </Collapsible>
  </div>;
}
