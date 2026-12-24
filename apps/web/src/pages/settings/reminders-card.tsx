import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing } from 'lucide-react';
import { Alert, Button, Card, Input, Locked, Toggle, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { t } from '../../i18n/t.ts';

type Reminders = { enabled: boolean; pic_days: number; department_days: number; since: string; updated_at: string | null; updated_by_email: string | null };

/** Emails about enquiries nobody marked Resolved: the PIC first, then the department admins. */
export function RemindersCard() {
  const { user } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const canEdit = user?.role === 'SUPER_ADMIN';
  const query = useQuery({ queryKey: ['enquiry-reminders'], queryFn: () => api<{ data: Reminders }>('/reminders/settings') });
  const saved = query.data?.data;
  const [form, setForm] = useState({ enabled: true, pic: '', department: '' });
  useEffect(() => { if (saved) setForm({ enabled: saved.enabled, pic: String(saved.pic_days), department: String(saved.department_days) }); }, [saved]);

  const pic = /^\d+$/.test(form.pic) ? Number(form.pic) : 0;
  const department = /^\d+$/.test(form.department) ? Number(form.department) : 0;
  const picProblem = pic >= 1 && pic <= 10 ? undefined : t('Whole number from 1 to 10');
  const departmentProblem = department > pic && department <= 20 ? undefined : t('Longer than the PIC, 20 at most');
  const changed = saved && (form.enabled !== saved.enabled || pic !== saved.pic_days || department !== saved.department_days);

  const save = useMutation({
    mutationFn: () => api<{ data: Reminders }>('/reminders/settings', { method: 'POST', body: JSON.stringify({ enabled: form.enabled, pic_days: pic, department_days: department }) }),
    onSuccess: (result) => { client.setQueryData(['enquiry-reminders'], result); toast({ title: t('Reminders saved') }); },
    onError: (cause) => toast({ tone: 'error', title: t('Reminders not saved'), body: cause instanceof Error ? cause.message : String(cause) }),
  });
  const locked = !canEdit || !saved || save.isPending;

  return <Card title={t('Reminders for open conversations')} subtitle={t('One email each working morning, for departments with the Resolved button on')} icon={BellRing}>
    <div className="flex flex-col gap-4">
      {query.isError && <Alert tone="critical" title={t('Could not load the reminders')}>{query.error.message}</Alert>}
      <Toggle checked={form.enabled} disabled={locked} label={t('Remind by email')} onChange={(enabled) => setForm({ ...form, enabled })}/>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Input label={t('The PIC, after')} suffix={t('working days')} inputMode="numeric" value={form.pic} disabled={locked || !form.enabled}
          error={saved ? picProblem : undefined} onChange={(event) => setForm({ ...form, pic: event.target.value })}/>
        <Input label={t('The department admins, after')} suffix={t('working days')} inputMode="numeric" value={form.department} disabled={locked || !form.enabled}
          error={saved ? departmentProblem : undefined} onChange={(event) => setForm({ ...form, department: event.target.value })}/>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {canEdit
          ? <Button variant="commit" disabled={locked || !changed || Boolean(picProblem || departmentProblem)} onClick={() => save.mutate()}>{save.isPending ? t('Saving…') : t('Save reminders')}</Button>
          : <Locked>{t('Only a super admin can change the reminders.')}</Locked>}
        {saved?.updated_at && <span className="text-caption text-muted tabular-nums">{t('Last changed')}{' '}{formatDateTime(saved.updated_at)}{saved.updated_by_email ? t(' by {0}', saved.updated_by_email) : ''}</span>}
      </div>
    </div>
  </Card>;
}
