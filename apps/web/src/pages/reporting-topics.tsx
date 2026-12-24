import { useState } from 'react';
import { Card, DataTable, Select, type DataTableColumn } from '../components';
import { t } from '../i18n/t.ts';

/** One topic of a category; without a code, the conversations that have none. */
export interface TopicRow { code: string | null; label: string | null; group: string | null; conversations: number; whatsapp: number; email: number }
interface TopicCategory { category: string; conversations: number; topics: TopicRow[] }

const count = (value: number) => <span className={value ? undefined : 'text-muted'}>{value.toLocaleString()}</span>;

/** What a department's conversations were about, one topic each, so the rows add up to its total. */
export function TopicsCard({ categories }: { categories: TopicCategory[] }) {
  const [picked, setPicked] = useState<string | null>(null);
  const listed = categories.filter((entry) => entry.topics.length);
  const shown = listed.find((entry) => entry.category === picked) ?? listed[0];
  if (!shown) return null;
  const columns: Array<DataTableColumn<TopicRow>> = [
    { key: 'topic', label: t('Topic'), render: (row) => row.code === null
      ? <span className="text-muted" title={t('These messages do not say what they are about, or are not sorted yet')}>{t('Not specified')}</span>
      : row.label },
    { key: 'conversations', label: t('Conversations'), align: 'right', phone: 'aside', render: (row) => <span className="font-semibold">{count(row.conversations)}</span> },
    { key: 'whatsapp', label: 'WhatsApp', align: 'right', render: (row) => count(row.whatsapp) },
    { key: 'email', label: 'Email', align: 'right', render: (row) => count(row.email) },
    { key: 'share', label: t('Share'), align: 'right', muted: true, render: (row) => (shown.conversations ? `${Math.round((row.conversations / shown.conversations) * 1000) / 10}%` : '0%') },
    ...(shown.topics.some((row) => row.group) ? [{ key: 'group', label: t('Report type'), muted: true, phone: 'wide' as const, render: (row: TopicRow) => row.group ?? '—' }] : []),
  ];

  return <Card title={t('What conversations were about')} padding={0} data-testid="reporting-topics"
    actions={listed.length > 1 && <Select compact className="w-auto" aria-label={t('Category')} value={shown.category}
      options={listed.map((entry) => ({ value: entry.category, label: entry.category }))} onChange={(event) => setPicked(event.target.value)} />}>
    <div className="mt-4 border-t border-hairline">
      <DataTable columns={columns} rows={shown.topics} rowKey={(row) => row.code ?? 'none'} phoneQuiet={(row) => !row.conversations} caption={t('Conversations of {0} by topic', shown.category)}/>
    </div>
  </Card>;
}
