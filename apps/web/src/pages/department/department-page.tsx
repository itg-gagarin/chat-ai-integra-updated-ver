import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SlidersHorizontal } from 'lucide-react';
import { useAuth } from '../../auth';
import { categoryLabel } from '../../categories';
import { Alert, Button, Card, Empty, Segmented, Tabs, Toggle } from '../../components';
import { limitOf } from '../../departments';
import { ApiError, api } from '../../lib';
import { useToast } from '../../toast';
import { useCategories } from '../../use-categories';
import type { EditablePolicy, Language, ValidationIssue } from '../rules-policy.types';
import { DefinitionCard } from '../rules/rules-category-editor';
import { ChecklistCard } from '../rules/rules-checklist-card';
import { RulesIntakeEditor } from '../rules/rules-intake-editor';
import { ApprovedFactsCard, AutoReplyCard, MisconductReplyCard } from '../rules/rules-response-editor';
import { issuePlace, plainMessage } from '../rules/rules-state';
import type { CategoryState } from '../rules/use-rules-policy';
import { UnsavedChangesDialog, useUnsavedChangesBlocker } from '../rules/use-unsaved-changes-blocker';
import { DepartmentEmailCard } from '../settings/email-rules-card';
import { PicDirectory } from '../settings/pic-directory';
import { departmentProblem, departmentSlice, type DepartmentSettings } from './department-state';
import { t } from '../../i18n/t.ts';

const TABS = [
  { id: 'messages', label: t('Messages') },
  { id: 'reply', label: t('Reply') },
  { id: 'questions', label: t('Questions') },
  { id: 'pics', label: t('PICs') },
  { id: 'email', label: 'Email' },
] as const;
type TabId = typeof TABS[number]['id'];
const EDIT = { read: true, edit: true, simulate: false, publish: false };

/** A department admin's settings: one department at a time, nothing about the others. */
export function DepartmentPage() {
  const { user } = useAuth();
  const categories = useCategories();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const own = limitOf(user).filter((code) => code !== 'OTHERS');
  const requested = params.get('department');
  const code = own.includes(requested ?? '') ? requested! : own[0];
  const [dirty, setDirty] = useState(false);
  const leaving = useUnsavedChangesBlocker({ dirty, reasons: ['policy'] });

  if (!code) return <Empty icon={SlidersHorizontal} title={t('No department yet')} body={t('A super admin adds one to your account in Settings, Users.')}/>;
  return <div className="flex max-w-[1040px] flex-col gap-6">
    {own.length > 1 && <Segmented label={t('Department')} value={code} className="self-start"
      // Two departments' edits would be saved apart, so one is finished before the next is opened.
      onChange={(next) => dirty ? toast({ tone: 'info', title: t('Save or discard your changes first') }) : setParams((current) => { const updated = new URLSearchParams(current); updated.set('department', next); return updated; })}
      options={own.map((entry) => ({ id: entry, label: categoryLabel(categories, entry) }))}/>}
    <Department key={code} code={code} onDirty={setDirty}/>
    <UnsavedChangesDialog blocked={leaving.blocked} reasons={leaving.reasons} stay={leaving.stay} leave={leaving.leave}/>
  </div>;
}

function Department({ code, onDirty }: { code: string; onDirty(dirty: boolean): void }) {
  const client = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: TabId = TABS.find((entry) => entry.id === requested)?.id ?? 'messages';
  const [language, setLanguage] = useState<Language>('id');
  const [local, setLocal] = useState<EditablePolicy | null>(null);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [emailDirty, setEmailDirty] = useState(false);
  const key = ['department-settings', code];
  const query = useQuery({ queryKey: key, queryFn: () => api<{ data: DepartmentSettings }>(`/department-settings/${code}`), refetchOnWindowFocus: false });
  const saved = query.data?.data;
  const policy = local ?? saved?.policy ?? null;

  useEffect(() => { onDirty(local !== null || emailDirty); return () => onDirty(false); }, [local, emailDirty, onDirty]);

  const save = useMutation({
    mutationFn: () => api<{ data: DepartmentSettings }>(`/department-settings/${code}`, {
      method: 'POST', body: JSON.stringify({ revision: saved!.revision, policy: departmentSlice({ ...saved!, policy: policy! }) }),
    }),
    onSuccess: (result) => {
      client.setQueryData(key, result);
      setLocal(null); setIssues([]);
      toast({ title: t('Saved'), body: t('New messages follow these settings.') });
    },
    onError: (cause) => {
      setIssues((cause instanceof ApiError ? (cause.body as { issues?: ValidationIssue[] })?.issues : undefined) ?? []);
      toast({ tone: 'error', title: t('Not saved'), body: cause instanceof Error ? cause.message : String(cause) });
    },
  });

  if (query.isPending) return <div className="py-10 text-center text-body text-muted" role="status">{t('Loading…')}</div>;
  if (!saved || !policy) return <Alert tone="critical" title={t('These settings could not be loaded')}>{query.error?.message}</Alert>;

  const update = (recipe: (next: EditablePolicy) => void) => {
    setLocal((previous) => { const next = structuredClone(previous ?? saved.policy); recipe(next); return next; });
    setIssues([]);
  };
  const state: CategoryState = { policy, update, capabilities: EDIT, issues, draft: true, overview: { editable: saved.policy } };
  const problem = local && departmentProblem({ code, policy });
  const behaviour = policy.routing.behaviour[code]!;

  return <>
    <Tabs value={tab} onChange={(next) => setParams((current) => { const updated = new URLSearchParams(current); updated.set('tab', next); return updated; })}
      tabs={TABS.map((entry) => ({ ...entry }))}/>

    {issues.length > 0 && <Alert tone="critical" title={t('{0} {1} to fix', issues.length, issues.length === 1 ? t('thing') : t('things'))}>
      <ul className="m-0 list-none p-0">{issues.slice(0, 6).map((issue, index) => <li key={index}>
        <span className="font-medium text-ink">{issuePlace(issue, [code])}</span>: {plainMessage(issue.message)}
      </li>)}</ul>
    </Alert>}

    {tab === 'messages' && <DefinitionCard state={state} category={code} department/>}
    {tab === 'reply' && <>
      <AutoReplyCard state={state} category={code} language={language} onLanguage={setLanguage}/>
      {saved.owns_misconduct && <MisconductReplyCard state={state} language={language} onLanguage={setLanguage}/>}
      <ApprovedFactsCard state={state} category={code}/>
      <Card title={t('Follow-up')}>
        <Toggle checked={behaviour.resolvable} label={t('Resolved button')} hint={t('PICs mark a conversation resolved and are reminded of the open ones. Only then do replies say the team will contact the customer.')}
          onChange={(on) => update((next) => { next.routing.behaviour[code]!.resolvable = on; })}/>
      </Card>
    </>}
    {tab === 'questions' && (code === 'SALES' ? <RulesIntakeEditor policy={state} department/>
      : <ChecklistCard state={state} category={code} language={language} onLanguage={setLanguage}/>)}
    {tab === 'pics' && <PicDirectory department={code}/>}
    {/* Kept mounted, so an edit survives a look at another tab. */}
    <div hidden={tab !== 'email'}><DepartmentEmailCard code={code} onDirty={setEmailDirty}/></div>

    {local && <div className="sticky bottom-[calc(var(--bottombar)+16px)] z-10 flex flex-wrap items-center gap-3 rounded-lg border border-hairline-strong bg-card px-5 py-3 shadow-menu">
      <span className="min-w-0 flex-1 text-body text-ink" role="status">{problem ?? t('Unsaved changes')}</span>
      <Button variant="outline" disabled={save.isPending} onClick={() => { setLocal(null); setIssues([]); }}>{t('Discard')}</Button>
      <Button variant="advance" disabled={save.isPending || Boolean(problem)} onClick={() => save.mutate()}>{save.isPending ? t('Saving…') : t('Save and apply')}</Button>
    </div>}
  </>;
}
