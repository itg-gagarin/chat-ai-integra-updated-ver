import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Boxes, Forward, Settings } from 'lucide-react';
import { Button, Card, Locked, Select, StatusPill } from '../../components';
import { CATEGORY_LABEL, type Category } from '../rules-policy.types';
import { Problem, matcher } from './rules-shared';
import type { PicChainEntry, RulesPolicy } from './use-rules-policy';

/** The live delivery chain of the desk a category is sent to, from the PIC registry. */
export function chainFor(state: RulesPolicy, category: Category): PicChainEntry[] | null {
  const target = state.policy?.routing.pic_category[category];
  if (!state.pic || !target) return null;
  return state.pic.routing?.[target] ?? [];
}

/**
 * Where one category's messages go: the team (the one routing choice the policy lets you make)
 * and the PICs on that team in the order they are tried.
 *
 * The chain is read from the PIC registry, not from the draft — names, numbers and priorities are
 * managed in Settings, and the link says so. Changing the team here changes which chain applies
 * once the draft is published.
 */
export function ForwardToCard({ state, category, onProductRouting }: {
  state: RulesPolicy; category: Category; onProductRouting(): void;
}) {
  const { policy, update, capabilities, draft, destinations, issues } = state;
  const navigate = useNavigate();
  const problem = matcher(issues, 'routing');
  const readOnly = !capabilities.edit || !draft;
  if (!policy) return null;

  const target = policy.routing.pic_category[category];
  /** Only general desks are offered here: product desks are chosen in Product routing. */
  const options = destinations.filter((destination) => destination.kind === 'general' && destination.routing_key === category)
    .concat(destinations.filter((destination) => destination.kind === 'general' && destination.routing_key !== category));
  const labelFor = (routingKey: string) =>
    destinations.find((destination) => destination.routing_key === routingKey)?.label ?? routingKey;
  const chain = chainFor(state, category);

  return <Card title="Forward to" subtitle="Tried in order, one PIC per message" icon={Forward} data-testid={`rules-routing-${category}`}>
    <div className="flex flex-col gap-3">
      <Select label="Team" value={target} disabled={readOnly}
        aria-label={`Team for ${CATEGORY_LABEL[category]} messages`}
        onChange={(event) => update((next) => { next.routing.pic_category[category] = event.target.value as Category; })}>
        {!options.some((destination) => destination.routing_key === target) && <option value={target}>{labelFor(target)}</option>}
        {options.map((destination) => <option key={destination.routing_key} value={destination.routing_key}>{destination.label}</option>)}
      </Select>
      <Problem messages={problem(`pic_category.${category}`)} />

      {chain === null && <div className="text-small text-muted">PIC details are not available right now.</div>}
      {chain !== null && !chain.length && <div className="flex items-start gap-2 rounded-md border border-hairline px-3 py-2 text-small text-ink">
        <AlertTriangle size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-status-amber" />
        <span>No active PIC on {labelFor(target)} yet. Add one in the PIC registry so these messages reach someone.</span>
      </div>}
      {chain !== null && chain.length > 0 && <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {chain.map((pic, index) => <li key={pic.id ?? `${pic.name}-${index}`}
          className="flex items-center gap-2.5 rounded-md border border-hairline px-2.5 py-2">
          <span className="w-5 shrink-0 text-small font-semibold tabular-nums text-muted">{index + 1}</span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-body font-medium text-ink">{pic.name}</div>
            <div className="truncate text-caption tabular-nums text-muted">{[pic.email, pic.wa_number].filter(Boolean).join(' · ')}</div>
          </div>
          <StatusPill tone={index === 0 ? 'emerald' : 'neutral'}>{index === 0 ? 'Main' : 'Backup'}</StatusPill>
        </li>)}
      </ol>}

      {category === 'SALES' && <div className="flex items-start gap-2 text-small leading-[1.5] text-muted">
        <Boxes size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
        <span>A Sales message about a known product goes to that product&apos;s team first.{' '}
          <button type="button" onClick={onProductRouting}
            className="rounded-xs font-medium text-ink underline decoration-hairline-strong underline-offset-2 hover:decoration-current focus-visible:shadow-focus focus-visible:outline-none">
            Product routing
          </button></span>
      </div>}

      <div>
        <Button variant="ghost" size="sm" icon={Settings} onClick={() => navigate('/settings')}>Manage in PIC registry</Button>
      </div>

      <Locked>
        Every category is always forwarded and this cannot be switched off. The system sends each message to one PIC,
        in priority order.
      </Locked>
    </div>
  </Card>;
}
