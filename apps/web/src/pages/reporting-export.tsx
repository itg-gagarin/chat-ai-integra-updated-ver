import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button, Dialog, Field, Segmented, Select } from '../components';
import { download } from '../lib';
import { useToast } from '../toast';
import { t, uiLanguage } from '../i18n/t.ts';

type Format = 'xlsx' | 'pdf';
const FORMATS: ReadonlyArray<{ id: Format; label: string }> = [{ id: 'xlsx', label: 'Excel' }, { id: 'pdf', label: 'PDF' }];

/**
 * The report on screen as a file: same period, same figures, in the dashboard's language.
 * `departments` are the ones this account may see; the server checks the choice again.
 */
export function ExportReport({ days, departments, limited }: { days: number; departments: string[]; limited: boolean }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<Format>('xlsx');
  const [department, setDepartment] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      const query = new URLSearchParams({ format, days: String(days), lang: uiLanguage, ...(department ? { department } : {}) });
      const name = await download(`/reporting/export?${query}`, `report.${format}`);
      setOpen(false);
      toast({ title: t('Report downloaded'), body: name });
    } catch (cause) {
      toast({ tone: 'error', title: t('Could not export the report'), body: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setBusy(false);
    }
  };

  return <>
    <Button variant="outline" icon={Download} onClick={() => setOpen(true)}>{t('Export')}</Button>
    {open && <Dialog title={t('Export report')} description={t('Last {0} days. Totals only, without customer names, numbers or messages.', days)} width={420} busy={busy} onClose={() => setOpen(false)}
      footer={<>
        <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{t('Cancel')}</Button>
        <Button variant="advance" icon={Download} disabled={busy} loading={busy} onClick={() => void run()}>{busy ? t('Exporting…') : t('Download')}</Button>
      </>}>
      <div className="flex flex-col gap-4">
        <Field label={t('File type')}><Segmented<Format> className="self-start" label={t('File type')} value={format} onChange={setFormat} options={FORMATS}/></Field>
        {departments.length > 1 && <Select label={t('Department')} value={department} onChange={(event) => setDepartment(event.target.value)}
          options={[{ value: '', label: limited ? t('All my departments') : t('All departments') }, ...departments]}/>}
      </div>
    </Dialog>}
  </>;
}
