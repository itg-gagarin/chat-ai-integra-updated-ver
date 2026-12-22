import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Archive, Boxes, Plus, Search, Settings, Users } from 'lucide-react';
import { Alert, Button, Card, Collapsible, Empty, Field, Input, Locked, Segmented, Select, StatusPill, Textarea, Toggle } from '../../components';
import { MasterDetail, MasterItem, PaneCaption, PhraseList, Problem, matcher } from './rules-shared';
import { PRODUCT_FILTERS, filterProductGroups, productDestinationState, toProductCode, type ProductFilter } from './rules-state';
import type { RulesPolicy } from './use-rules-policy';

const STATE_TONE = { success: 'emerald', warning: 'amber', neutral: 'neutral' } as const;

/**
 * Sales product groups as list–detail.
 *
 * The list is searchable and filterable on the left — including a "No PIC" filter, which is the
 * question an operator actually arrives with — and the detail pane leads with the business name,
 * pushing the permanent code and the routing key down to where they belong.
 */
export function RulesProductEditor({ policy: state }: { policy: RulesPolicy }) {
  const { policy, update, capabilities, draft, issues, staffing } = state;
  const problem = matcher(issues, 'product_routing');
  const readOnly = !capabilities.edit || !draft;

  const [filter, setFilter] = useState<ProductFilter>('all');
  const [search, setSearch] = useState('');
  const [openCode, setOpenCode] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState('');

  const products = policy?.product_routing;
  const visible = useMemo(
    () => (products ? filterProductGroups(products.groups, { filter, search, staffing }) : []),
    [products, filter, search, staffing],
  );

  if (!policy || !products) return null;
  const selected = products.groups.find((group) => group.code === openCode) ?? visible[0] ?? null;
  const index = products.groups.findIndex((group) => group.code === selected?.code);

  const patch = (code: string, part: Partial<(typeof products.groups)[number]>) => update((next) => {
    const target = next.product_routing.groups.find((group) => group.code === code);
    if (target) Object.assign(target, part);
  });

  const addGroup = () => {
    const code = toProductCode(newLabel);
    if (!code || products.groups.some((group) => group.code === code)) return;
    update((next) => {
      next.product_routing.groups.push({
        code, label: newLabel.trim(), description: '', examples: [], retrieval_terms: [],
        routing_key: `SALES_${code}`, active: true,
      });
    });
    setNewLabel('');
    setOpenCode(code);
    setFilter('all');
  };

  const counts = {
    all: products.groups.length,
    active: products.groups.filter((group) => group.active).length,
    archived: products.groups.filter((group) => !group.active).length,
    unstaffed: products.groups.filter((group) => group.active && (staffing[group.routing_key] ?? 0) === 0).length,
  };

  return <div className="flex flex-col gap-4">
    <PaneCaption>
      Sales messages can go to a different team depending on the product asked about. Other categories are not affected.
    </PaneCaption>

    {!products.enabled && <Alert tone="warning" title="Product routing is off">
      Every Sales message goes to General sales. Switch it on under General product routing settings to start using
      product groups.
    </Alert>}

    {counts.unstaffed > 0 && products.enabled && <Alert tone="warning"
      title={`${counts.unstaffed} active product ${counts.unstaffed === 1 ? 'group has' : 'groups have'} no PIC`}>
      Messages that match these groups go to <strong className="font-medium text-ink">General sales</strong> until a PIC
      is added in Settings.
    </Alert>}

    <MasterDetail
      listLabel="Product groups"
      list={<div className="flex flex-col gap-3">
        <Input compact icon={Search} value={search} placeholder="Search groups"
          aria-label="Search product groups" onChange={(event) => setSearch(event.target.value)} />
        <Segmented size="sm" label="Filter product groups" value={filter} onChange={setFilter}
          options={PRODUCT_FILTERS.map((entry) => ({ ...entry, count: counts[entry.id] }))} />
        <div className="flex flex-col gap-2">
          {visible.map((group) => {
            const staffed = productDestinationState({ active: group.active, routingKey: group.routing_key, staffing });
            return <MasterItem key={group.code} selected={selected?.code === group.code} onSelect={() => setOpenCode(group.code)}
              testId={`rules-product-${group.code}`}
              title={group.label || group.code} meta={staffed.label}
              badge={staffed.tone === 'warning'
                ? <AlertTriangle size={14} className="shrink-0 text-status-amber" aria-label="No PIC" />
                : undefined} />;
          })}
          {!visible.length && <div className="rounded-md border border-dashed border-hairline-strong p-4 text-center text-small text-muted">
            No group matches. Clear the search or the filter to see all {counts.all} groups.
          </div>}
        </div>
        {!readOnly && <div className="flex flex-col gap-2 rounded-md border border-hairline bg-card p-3">
          <Input id="rules-new-group" compact label="Add a group" value={newLabel} placeholder="For example: Rattan lamps"
            onChange={(event) => setNewLabel(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addGroup(); } }} />
          <Button variant="outline" size="sm" icon={Plus} fullWidth disabled={!toProductCode(newLabel)} onClick={addGroup}>
            Add group
          </Button>
        </div>}
      </div>}
      detail={selected ? <ProductDetail
        key={selected.code} state={state} group={selected} index={index} readOnly={readOnly}
        problem={problem} onPatch={patch} onArchived={() => setOpenCode(null)}
      /> : <Card><Empty icon={Boxes} title="No product group selected" body="Pick a product group on the left to change it." /></Card>}
    />

    <Collapsible id="rules-product-global"
      title="General product routing settings"
      summary="Switch routing by product on or off, and set how sure the AI must be before a message goes to a product team.">
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Toggle checked={products.enabled} disabled={readOnly}
            label="Route Sales messages by product"
            hint="When off, every Sales message goes to General sales."
            onChange={(next) => update((draftPolicy) => { draftPolicy.product_routing.enabled = next; })} />
        </div>
        <Field label="Minimum confidence" hint="Below this, the message goes to General sales.">
          <Select value={products.minimum_confidence} disabled={readOnly}
            onChange={(event) => update((next) => { next.product_routing.minimum_confidence = event.target.value as 'high' | 'medium'; })}>
            <option value="medium">Fairly sure (recommended)</option>
            <option value="high">Only when sure</option>
          </Select>
          <Problem messages={problem('minimum_confidence')} />
        </Field>
      </div>
    </Collapsible>

    <Locked>
      Product routing applies only to Sales and can only point to a Sales team. An unknown product, an unsure AI, an
      archived group or a team without a PIC sends the message to General sales.
    </Locked>
  </div>;
}

function ProductDetail({ state, group, index, readOnly, problem, onPatch, onArchived }: {
  state: RulesPolicy;
  group: NonNullable<RulesPolicy['policy']>['product_routing']['groups'][number];
  index: number; readOnly: boolean;
  problem: (...fragments: string[]) => string[];
  onPatch(code: string, part: Record<string, unknown>): void;
  onArchived(): void;
}) {
  const navigate = useNavigate();
  const staffed = productDestinationState({ active: group.active, routingKey: group.routing_key, staffing: state.staffing });
  const picCount = state.staffing[group.routing_key] ?? 0;

  return <div className="flex flex-col gap-4">
    <Card title={group.label || group.code} icon={Boxes} subtitle={<>Permanent code: <span className="font-mono">{group.code}</span></>}
      actions={<Toggle checked={group.active} disabled={readOnly} label="Active"
        onChange={(next) => onPatch(group.code, { active: next })} />}>
      <div className="flex flex-col gap-4">
        <Field label="Group name" hint="The name people read. It can change at any time; the code stays.">
          <Input value={group.label} disabled={readOnly}
            onChange={(event) => onPatch(group.code, { label: event.target.value })} />
          <Problem messages={problem(`groups.${index}.label`)} />
        </Field>

        <Field label="Product description" hint="Which goods belong to this group. The AI reads it to recognise messages.">
          <Textarea rows={3} value={group.description} disabled={readOnly}
            onChange={(event) => onPatch(group.code, { description: event.target.value })} />
          <Problem messages={problem(`groups.${index}.description`)} />
        </Field>

        <div className="grid gap-4 lg:grid-cols-2">
          <Field label="Customer message examples" hint="Real examples help the AI recognise this group the most.">
            <PhraseList items={group.examples} readOnly={readOnly} label="Example"
              placeholder="For example: need 50 hotel room doors"
              onChange={(next) => onPatch(group.code, { examples: next })} />
            <Problem messages={problem(`groups.${index}.examples`)} />
          </Field>
          <Field label="Catalogue search terms" hint="Terms used to find the relevant catalogue pages.">
            <PhraseList items={group.retrieval_terms} readOnly={readOnly} label="Search term"
              placeholder="For example: door frame"
              onChange={(next) => onPatch(group.code, { retrieval_terms: next })} />
            <Problem messages={problem(`groups.${index}.retrieval_terms`)} />
          </Field>
        </div>

        {group.active && !group.examples.length && !group.retrieval_terms.length &&
          <Alert tone="warning" title="Add an example or a search term">
            An active group needs at least one example or one search term, so the AI has something to recognise it by.
          </Alert>}
      </div>
    </Card>

    <Card title="Receiving team" icon={Users} subtitle={staffed.detail}
      actions={<StatusPill tone={STATE_TONE[staffed.tone]} dot>{staffed.label}</StatusPill>}>
      <div className="flex flex-col gap-3">
        <dl className="m-0 grid gap-2 sm:grid-cols-3">
          <div className="rounded-md border border-hairline p-3">
            <dt className="text-label text-muted">Main PIC</dt>
            <dd className="m-0 mt-1 text-body font-medium text-ink">{picCount > 0 ? 'Assigned' : 'None yet'}</dd>
          </div>
          <div className="rounded-md border border-hairline p-3">
            <dt className="text-label text-muted">Backup PICs</dt>
            <dd className="m-0 mt-1 text-body font-medium tabular-nums text-ink">{Math.max(0, picCount - 1)}</dd>
          </div>
          <div className="rounded-md border border-hairline p-3">
            <dt className="text-label text-muted">If no PIC is available</dt>
            <dd className="m-0 mt-1 text-body font-medium text-ink">General sales</dd>
          </div>
        </dl>
        <div>
          <Button variant="ghost" size="sm" icon={Settings} onClick={() => navigate('/settings')}>Manage PICs for this team in Settings</Button>
        </div>
      </div>
    </Card>

    <Collapsible id={`rules-product-advanced-${group.code}`}
      title="Technical details of this group"
      summary="The permanent code and the destination team key. Change the key only when the team really differs from the default.">
      <div className="flex flex-col gap-4">
        <Input label="Group code (permanent)" hint="History and reports use it, so it cannot change." mono
          value={group.code} disabled readOnly />
        <div>
          <Input label="Destination team key" hint="Made from the group name. It must start with SALES_ and match a PIC key in Settings." mono
            value={group.routing_key} disabled={readOnly}
            onChange={(event) => onPatch(group.code, { routing_key: event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') })} />
          <Problem messages={problem(`groups.${index}.routing_key`)} />
        </div>
        <p className="m-0 text-small leading-[1.5] text-muted">
          The product catalogue in the Knowledge base only helps the AI <em>recognise</em> the product. Which team the
          message goes to is decided entirely by the groups on this page; a document can never choose a team or a number.
        </p>
      </div>
    </Collapsible>

    {!readOnly && group.active && <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" size="sm" icon={Archive} className="text-status-red"
        onClick={() => { onPatch(group.code, { active: false }); onArchived(); }}>
        Archive this group
      </Button>
      <span className="text-small text-muted">
        Archiving does not delete the group. The code is kept for history, and matching messages go to General sales.
      </span>
    </div>}
  </div>;
}
