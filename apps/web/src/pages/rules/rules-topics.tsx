import { Plus, Trash2 } from 'lucide-react';
import { Button, Collapsible, IconButton, Input, Select } from '../../components';
import { REPORT_TYPE_LABEL, type Category, type Topic } from '../rules-policy.types';
import { Problem } from './rules-shared';
import { questionKey } from './rules-state';
import { t } from '../../i18n/t.ts';

const MOST_TOPICS = 40;

/** What the reports count this category's conversations under (2026-12-23). The AI picks one per message. */
export function TopicList({ category, topics, published, readOnly, problems, onChange }: {
  category: Category; topics: Topic[];
  /** Codes already counted under: renaming one keeps its history. */
  published: ReadonlySet<string>;
  readOnly: boolean; problems: string[]; onChange(next: Topic[]): void;
}) {
  // HR and Internal audit also receive reports of misconduct, each its own kinds.
  const kinds = Object.entries(REPORT_TYPE_LABEL[category] ?? {});
  const set = (index: number, part: Partial<Topic>) => onChange(topics.map((topic, position) => (position === index ? { ...topic, ...part } : topic)));

  return <Collapsible id={`rules-topics-${category}`} title={t('Topics in the report')} summary={t('{0} topics', topics.length)}>
    <div className="flex flex-col gap-2">
      {topics.map((topic, index) => <div key={index} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
        <Input compact wrapperClassName="min-w-0 basis-full sm:flex-1 sm:basis-0" value={topic.label} maxLength={60} disabled={readOnly}
          aria-label={t('Name of topic {0}', index + 1)}
          onChange={(event) => {
            const label = event.target.value;
            const taken = topics.filter((_, position) => position !== index).map((entry) => entry.code);
            set(index, { label, ...(published.has(topic.code) ? {} : { code: questionKey(label, taken) }) });
          }} />
        {kinds.length > 0 && <Select compact className="min-w-0 flex-1 sm:w-48 sm:flex-none" value={topic.report_type ?? ''} disabled={readOnly}
          aria-label={t('Kind of topic {0}', index + 1)}
          options={[{ value: '', label: t('Ordinary message') }, ...kinds.map(([value, label]) => ({ value, label }))]}
          onChange={(event) => set(index, { report_type: (event.target.value || null) as Topic['report_type'] })} />}
        {!readOnly && <IconButton icon={Trash2} variant="ghost" label={t('Remove topic {0}', index + 1)}
          onClick={() => onChange(topics.filter((_, position) => position !== index))} />}
      </div>)}
      <Problem messages={problems} />
      {!readOnly && topics.length < MOST_TOPICS && <div><Button variant="outline" size="sm" icon={Plus}
        onClick={() => onChange([...topics, { code: questionKey('', topics.map((topic) => topic.code)), label: '', report_type: kinds.length ? kinds[0]![0] as Topic['report_type'] : null }])}>{t('Add topic')}</Button></div>}
    </div>
  </Collapsible>;
}
