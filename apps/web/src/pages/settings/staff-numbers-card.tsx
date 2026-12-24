import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IdCard, Plus, Trash2 } from 'lucide-react';
import { Alert, Button, Card, IconButton, Input, Locked, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { t } from '../../i18n/t.ts';

type StaffNumber = { wa_number: string; note: string };
type StaffNumbers = { numbers: StaffNumber[]; updated_at: string | null; updated_by_email: string | null };

/** Phones of Integra's own people: answered, but not counted in the reports and not sent to a PIC. */
export function StaffNumbersCard() {
  const { user } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const canEdit = user?.role === 'SUPER_ADMIN';
  const query = useQuery({ queryKey: ['staff-numbers'], queryFn: () => api<{ data: StaffNumbers }>('/settings/staff-numbers') });
  const saved = query.data?.data;
  const [numbers, setNumbers] = useState<StaffNumber[]>([]);
  const [draft, setDraft] = useState<StaffNumber>({ wa_number: '', note: '' });
  useEffect(() => { if (saved) setNumbers(saved.numbers); }, [saved]);

  const save = useMutation({
    mutationFn: (change: { numbers: StaffNumber[]; done: string }) =>
      api<{ data: StaffNumbers }>('/settings/staff-numbers', { method: 'POST', body: JSON.stringify({ numbers: change.numbers }) }),
    onSuccess: (result, change) => { client.setQueryData(['staff-numbers'], result); toast({ title: change.done }); },
    onError: (cause) => {
      if (saved) setNumbers(saved.numbers);
      toast({ tone: 'error', title: t('Staff numbers not saved'), body: cause instanceof Error ? cause.message : String(cause) });
    },
  });
  const commit = (next: StaffNumber[], done: string) => { setNumbers(next); save.mutate({ numbers: next, done }); };
  const add = () => {
    const wa_number = draft.wa_number.trim();
    if (!wa_number) return;
    setDraft({ wa_number: '', note: '' });
    commit([...numbers, { wa_number, note: draft.note.trim() }], t('Staff number added'));
  };
  const busy = save.isPending || !saved;

  return <Card title={t('Staff numbers')} subtitle={t('Answered, but not counted in the reports and not forwarded. Messages to HR and reports of misconduct are still forwarded.')} icon={IdCard}>
    <div className="flex flex-col gap-4">
      {query.isError && <Alert tone="critical" title={t('Could not load the staff numbers')}>{query.error.message}</Alert>}
      <div className="flex flex-col gap-2">
        {numbers.length === 0
          ? <p className="m-0 text-body text-muted">{t('None')}</p>
          : numbers.map((entry) => <div key={entry.wa_number} className="flex min-h-10 flex-wrap items-center gap-3 rounded-md border border-hairline py-1 pl-3 pr-1">
              <span className="font-mono text-small font-medium text-ink">{entry.wa_number}</span>
              {entry.note && <span className="text-small text-muted">{entry.note}</span>}
              {canEdit && <IconButton icon={Trash2} variant="ghost" size={28} className="ml-auto" disabled={busy} label={t('Remove {0}', entry.wa_number)}
                onClick={() => commit(numbers.filter((other) => other.wa_number !== entry.wa_number), t('Staff number removed'))}/>}
            </div>)}
      </div>
      {canEdit ? <div className="flex flex-wrap items-end gap-3">
        <Input label={t('WhatsApp number')} mono wrapperClassName="w-56" value={draft.wa_number} placeholder="0812-3456-7890" disabled={busy}
          onChange={(event) => setDraft({ ...draft, wa_number: event.target.value })} onKeyDown={(event) => { if (event.key === 'Enter') add(); }}/>
        <Input label={t('Note')} wrapperClassName="w-56" value={draft.note} disabled={busy}
          onChange={(event) => setDraft({ ...draft, note: event.target.value })} onKeyDown={(event) => { if (event.key === 'Enter') add(); }}/>
        <Button variant="commit" size="lg" icon={Plus} disabled={busy || !draft.wa_number.trim()} onClick={add}>{t('Add number')}</Button>
      </div> : <Locked className="self-start">{t('Only a super admin can change the staff numbers.')}</Locked>}
      {saved?.updated_at && <p className="m-0 text-caption text-muted tabular-nums">{t('Last changed')}{' '}{formatDateTime(saved.updated_at)}{saved.updated_by_email ? t(' by {0}', saved.updated_by_email) : ''}</p>}
    </div>
  </Card>;
}
