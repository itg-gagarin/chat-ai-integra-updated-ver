import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Archive, Boxes, Plus, Search, Settings, Users } from 'lucide-react';
import { Alert, Button, Card, Collapsible, Empty, Field, Input, Segmented, Select, StatusPill, Textarea, Toggle } from '../../components';
import { MasterDetail, MasterItem, PhraseList, Problem, matcher } from './rules-shared';
import { PRODUCT_FILTERS, filterProductGroups, productDestinationState, toProductCode, type ProductFilter } from './rules-state';
import type { RulesPolicy } from './use-rules-policy';
import { t } from '../../i18n/t.ts';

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

  return <div className="flex flex-col gap-6">
    {!products.enabled && <Alert tone="warning" title={t('Product routing is off: every Sales message goes to General sales')} />}

    <MasterDetail
      listLabel={t('Product groups')}
      list={<div className="flex flex-col gap-3">
        <Input compact icon={Search} value={search} placeholder={t('Search groups')}
          aria-label={t('Search product groups')} onChange={(event) => setSearch(event.target.value)} />
        <Segmented size="sm" label={t('Filter product groups')} value={filter} onChange={setFilter}
          options={PRODUCT_FILTERS.map((entry) => ({ ...entry, count: counts[entry.id] }))} />
        <div className="flex flex-col gap-2">
          {visible.map((group) => {
            const staffed = productDestinationState({ active: group.active, routingKey: group.routing_key, staffing });
            return <MasterItem key={group.code} selected={selected?.code === group.code} onSelect={() => setOpenCode(group.code)}
              testId={`rules-product-${group.code}`}
              title={group.label || group.code} meta={staffed.label}
              badge={staffed.tone === 'warning'
                ? <AlertTriangle size={14} className="shrink-0 text-status-amber" aria-label={t('No PIC')} />
                : undefined} />;
          })}
          {!visible.length && <div className="rounded-md border border-dashed border-hairline-strong p-4 text-center text-small text-muted">{t('No group matches.')}</div>}
        </div>
        {!readOnly && <div className="flex flex-col gap-2 rounded-md border border-hairline bg-card p-3">
          <Input id="rules-new-group" compact label={t('Add a group')} value={newLabel} placeholder={t('For example: Rattan lamps')}
            onChange={(event) => setNewLabel(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addGroup(); } }} />
          <Button variant="outline" size="sm" icon={Plus} fullWidth disabled={!toProductCode(newLabel)} onClick={addGroup}>{t('Add group')}</Button>
        </div>}
      </div>}
      detail={selected ? <ProductDetail
        key={selected.code} state={state} group={selected} index={index} readOnly={readOnly}
        problem={problem} onPatch={patch} onArchived={() => setOpenCode(null)}
      /> : <Card><Empty icon={Boxes} title={t('No product group selected')} body={t('Pick a product group on the left to change it.')} /></Card>}
    />

    <Collapsible id="rules-product-global"
      title={t('Product routing settings')}>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Toggle checked={products.enabled} disabled={readOnly}
            label={t('Route Sales messages by product')}
            onChange={(next) => update((draftPolicy) => { draftPolicy.product_routing.enabled = next; })} />
        </div>
        <Field label={t('Minimum confidence')} hint={t('Below this, the message goes to General sales.')}>
          <Select value={products.minimum_confidence} disabled={readOnly}
            onChange={(event) => update((next) => { next.product_routing.minimum_confidence = event.target.value as 'high' | 'medium'; })}>
            <option value="medium">{t('Fairly sure (recommended)')}</option>
            <option value="high">{t('Only when sure')}</option>
          </Select>
          <Problem messages={problem('minimum_confidence')} />
        </Field>
      </div>
    </Collapsible>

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

  return <div className="flex flex-col gap-4">
    <Card title={group.label || group.code} icon={Boxes}
      actions={<Toggle checked={group.active} disabled={readOnly} label={t('Active')}
        onChange={(next) => onPatch(group.code, { active: next })} />}>
      <div className="flex flex-col gap-4">
        <Field label={t('Group name')}>
          <Input value={group.label} disabled={readOnly}
            onChange={(event) => onPatch(group.code, { label: event.target.value })} />
          <Problem messages={problem(`groups.${index}.label`)} />
        </Field>

        <Field label={t('Product description')}>
          <Textarea rows={3} value={group.description} disabled={readOnly}
            onChange={(event) => onPatch(group.code, { description: event.target.value })} />
          <Problem messages={problem(`groups.${index}.description`)} />
        </Field>

        <div className="grid gap-4 lg:grid-cols-2">
          <Field label={t('Example messages')} hint={t('One per line')}>
            <PhraseList items={group.examples} readOnly={readOnly} label={t('Example')}
              placeholder={t('For example: need 50 hotel room doors')}
              onChange={(next) => onPatch(group.code, { examples: next })} />
            <Problem messages={problem(`groups.${index}.examples`)} />
          </Field>
          <Field label={t('Catalogue search terms')} hint={t('One per line')}>
            <PhraseList items={group.retrieval_terms} readOnly={readOnly} label={t('Search term')}
              placeholder={t('For example: door frame')}
              onChange={(next) => onPatch(group.code, { retrieval_terms: next })} />
            <Problem messages={problem(`groups.${index}.retrieval_terms`)} />
          </Field>
        </div>

        {group.active && !group.examples.length && !group.retrieval_terms.length &&
          <Alert tone="warning" title={t('Add an example or a search term')} />}
      </div>
    </Card>

    <Card title={t('Receiving team')} icon={Users} subtitle={staffed.detail}
      actions={<StatusPill tone={STATE_TONE[staffed.tone]} dot>{staffed.label}</StatusPill>}>
      <div className="flex flex-col gap-3">
        <div>
          <Button variant="ghost" size="sm" icon={Settings} onClick={() => navigate('/settings?tab=pic')}>{t('Manage PICs')}</Button>
        </div>
      </div>
    </Card>

    <Collapsible id={`rules-product-advanced-${group.code}`}
      title={t('Codes')}>
      <div className="flex flex-col gap-4">
        <Input label={t('Group code (permanent)')} mono
          value={group.code} disabled readOnly />
        <div>
          <Input label={t('Destination team key')} hint={t('Starts with SALES_')} mono
            value={group.routing_key} disabled={readOnly}
            onChange={(event) => onPatch(group.code, { routing_key: event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') })} />
          <Problem messages={problem(`groups.${index}.routing_key`)} />
        </div>
      </div>
    </Collapsible>

    {!readOnly && group.active && <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" size="sm" icon={Archive} className="text-status-red"
        onClick={() => { onPatch(group.code, { active: false }); onArchived(); }}>{t('Archive this group')}</Button>
    </div>}
  </div>;
}
