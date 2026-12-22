import { Plus, X } from 'lucide-react';
import { Button, IconButton, Input } from '../../components';

/**
 * One editable list of email addresses on the Email sender tab: the addresses as removable chips
 * and the field that adds the next one. Used by the forward copies (CC, BCC) and the alert
 * recipients. Checking an address and saving the list stay with the card that owns it.
 */
export function AddressList({ id, name, hint, empty, max, addresses, draft, problem, canEdit, busy, onDraft, onAdd, onRemove }: {
  /** Unique on the page; names the section's heading. */
  id: string;
  /** How the list is named in labels: "CC", "Alert". */
  name: string;
  hint: string;
  /** Shown when the list has no addresses: what happens then. */
  empty: string;
  max: number;
  addresses: string[];
  draft: string;
  problem?: string;
  /** SUPER_ADMIN only: without it the chips have no remove button and there is no field. */
  canEdit: boolean;
  busy: boolean;
  onDraft: (value: string) => void;
  onAdd: () => void;
  onRemove: (address: string) => void;
}) {
  const headingId = `${id}-heading`;
  return <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2 rounded-md border border-hairline p-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <span id={headingId} className="text-label text-ink">{name}</span>
      <span className="text-caption text-muted tabular-nums">{addresses.length} of {max}</span>
    </div>
    <p className="m-0 text-small text-muted">{hint}</p>

    {addresses.length
      ? <ul aria-label={`${name} addresses`} className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {addresses.map((address) => <li key={address}
            className={`inline-flex h-7 min-w-0 max-w-full items-center gap-1 rounded-md border border-hairline pl-2.5 ${canEdit ? 'pr-0.5' : 'pr-2.5'}`}>
            <span className="truncate font-mono text-[12px] text-ink" title={address}>{address}</span>
            {canEdit && <IconButton icon={X} variant="ghost" size={24} label={`Remove ${address} from ${name}`}
              disabled={busy} onClick={() => onRemove(address)}/>}
          </li>)}
        </ul>
      : <p className="m-0 text-small text-muted">{empty}</p>}

    {canEdit
      ? <div className="flex flex-wrap items-start gap-2">
          <Input type="email" aria-label={`Add a ${name} address`} placeholder="name@integragroup.co.id" value={draft}
            wrapperClassName="min-w-0 flex-1 sm:max-w-sm" disabled={busy} error={problem}
            hint="Press Enter to add it to the list. Changes apply once saved."
            onChange={(event) => onDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              onAdd();
            }}/>
          <Button variant="outline" size="lg" icon={Plus} disabled={busy || !draft.trim()} onClick={onAdd}>Add</Button>
        </div>
      : problem && <span role="alert" className="text-small text-status-red">{problem}</span>}
  </section>;
}
