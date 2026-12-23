import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, FlaskConical, MailQuestion, Plus, Trash2 } from 'lucide-react';
import { Alert, Button, Card, ConfirmDialog, IconButton, Input, Locked, Select, Segmented, StatusPill, Textarea, Toggle, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { categoryLabel, selectableCodes } from '../../categories';
import { api, cn } from '../../lib';
import { useToast } from '../../toast';
import { useCategories } from '../../use-categories';
import { categoryTone, flagLabel, languageLabel, othersReasonLabel } from '../conversation-thread';
import { AddressList } from './address-list';
import type { EmailLevel } from './email-channel';
import {
  EMPTY_TEAM, FLOWS, MAX_COPIES, MAX_QUESTIONS, copyProblem, moved, questionKey, questionsProblem, rulesProblems, sameRules,
  type EmailQuestion, type EmailRules, type EmailTeam,
} from './email-rules';
import { normalizeAddress } from './forward-recipients';
import { t } from '../../i18n/t.ts';

type Saved = { rules: EmailRules; updated_at: string | null; updated_by_email: string | null; defaults: EmailRules };
const KEY = ['email-channel', 'rules'];
const problem = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
/** Mirrors RULE_POLICY_DRAFT_ROLES in the API. */
const canEditRules = (role: string | undefined) => role === 'SUPER_ADMIN' || role === 'RULE_EDITOR';

/** Settings, Email channel: what the assistant asks by email, in which order, how it answers and who is copied in. */
export function EmailRulesCard({ levels }: { levels: Record<string, EmailLevel> }) {
  const { user } = useAuth();
  const query = useQuery({ queryKey: KEY, queryFn: () => api<{ data: Saved }>('/settings/email-channel/rules') });
  const canEdit = canEditRules(user?.role);
  const saved = query.data?.data;
  if (query.isPending) return <Card title={t('Email rules')} icon={MailQuestion}><div className="text-body text-muted" role="status">{t('Loading…')}</div></Card>;
  if (!saved) return <Alert tone="critical" title={t('The email rules could not be loaded')}>{problem(query.error)}</Alert>;
  return <RulesForm key={saved.updated_at ?? 'shipped'} saved={saved} levels={levels} canEdit={canEdit}/>;
}

/** One team's questions, signature and copies. The same form for a super admin and for the department itself. */
function TeamFields({ code, team, error, canEdit, busy, onChange }: {
  code: string; team: EmailTeam; error?: string; canEdit: boolean; busy: boolean; onChange(patch: Partial<EmailTeam>): void;
}) {
  const disabled = !canEdit || busy;
  return <>
    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
      <Select label={t('When to forward')} value={team.flow} options={FLOWS} disabled={disabled} onChange={(event) => onChange({ flow: event.target.value as EmailTeam['flow'] })}/>
      <Input label={t('Signed as')} value={team.signature} maxLength={80} placeholder="Sales Support Team" disabled={disabled} onChange={(event) => onChange({ signature: event.target.value })}/>
    </div>
    <Questions key={code} list={team.questions} error={error} disabled={disabled} canEdit={canEdit} onChange={(questions) => onChange({ questions })}/>
    <Copies key={`cc-${code}`} id="cc-team" name="CC" list={team.cc} canEdit={canEdit} busy={busy} onChange={(cc) => onChange({ cc })}/>
    <Toggle checked={team.cc_pic} disabled={disabled} onChange={(cc_pic) => onChange({ cc_pic })} label={t('CC the PIC as well')}/>
    <Textarea label={t('Guidance for the AI')} rows={3} maxLength={1500} value={team.guidance} disabled={disabled} onChange={(event) => onChange({ guidance: event.target.value })}/>
  </>;
}

type DepartmentEmail = { team: EmailTeam; revision: string; mode: 'off' | 'read_only' | 'live'; level: EmailLevel | 'nothing' };

/** A department's own email rules, on its own page. Whether anything is sent at all is a super admin's switch. */
export function DepartmentEmailCard({ code, onDirty }: { code: string; onDirty(dirty: boolean): void }) {
  const client = useQueryClient();
  const toast = useToast();
  const key = ['department-email', code];
  const query = useQuery({ queryKey: key, queryFn: () => api<{ data: DepartmentEmail }>(`/settings/email-channel/departments/${code}`), refetchOnWindowFocus: false });
  const saved = query.data?.data;
  const [local, setLocal] = useState<EmailTeam | null>(null);
  const team = local ?? saved?.team;
  useEffect(() => onDirty(local !== null), [local, onDirty]);
  const save = useMutation({
    mutationFn: () => api<{ data: DepartmentEmail }>(`/settings/email-channel/departments/${code}`, { method: 'POST', body: JSON.stringify({ revision: saved!.revision, team }) }),
    onSuccess: (result) => { client.setQueryData(key, result); setLocal(null); toast({ title: t('Email settings saved'), body: t('They apply to the next mail.') }); },
    onError: (cause) => toast({ tone: 'error', title: t('Email settings not saved'), body: problem(cause) }),
  });
  if (query.isPending) return <Card title="Email" icon={MailQuestion}><div className="text-body text-muted" role="status">{t('Loading…')}</div></Card>;
  if (!saved || !team) return <Alert tone="critical" title={t('The email settings could not be loaded')}>{problem(query.error)}</Alert>;
  const error = questionsProblem(team.questions);
  const state = saved.mode === 'off' ? t('Email is off')
    : saved.mode === 'read_only' ? t('Read only: nothing is sent')
      : saved.level === 'reply' ? t('Live: forwarded and answered') : saved.level === 'forward' ? t('Live: forwarded, not answered') : t('Live, but nothing is sent for this department');
  return <Card title="Email" icon={MailQuestion} actions={<StatusPill tone={saved.mode === 'live' && saved.level === 'reply' ? 'emerald' : 'neutral'} dot title={t('Set by a super admin')}>{state}</StatusPill>}>
    <div className="flex flex-col gap-6">
      <TeamFields code={code} team={team} error={error ?? undefined} canEdit busy={save.isPending} onChange={(patch) => setLocal({ ...team, ...patch })}/>
      <div className="flex flex-wrap gap-2 border-t border-hairline pt-5">
        <Button variant="commit" disabled={!local || Boolean(error) || save.isPending} onClick={() => save.mutate()}>{save.isPending ? t('Saving…') : t('Save email settings')}</Button>
        <Button variant="outline" disabled={!local || save.isPending} onClick={() => setLocal(null)}>{t('Discard changes')}</Button>
      </div>
    </div>
  </Card>;
}

function RulesForm({ saved, levels, canEdit }: { saved: Saved; levels: Record<string, EmailLevel>; canEdit: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const categories = useCategories();
  const [rules, setRules] = useState(saved.rules);
  const [tab, setTab] = useState('general');
  const [resetting, setResetting] = useState(false);
  const save = useMutation({
    mutationFn: (next: EmailRules | null) => api<{ data: Saved }>('/settings/email-channel/rules', { method: 'POST', body: JSON.stringify({ rules: next, updated_at: saved.updated_at }) }),
    onSuccess: (result) => { setResetting(false); setRules(result.data.rules); client.setQueryData(KEY, result); toast({ title: t('Email rules saved'), body: t('They apply to the next mail.') }); },
    onError: (cause) => { setResetting(false); toast({ tone: 'error', title: t('Email rules not saved'), body: problem(cause) }); },
  });
  const disabled = !canEdit || save.isPending;
  const problems = rulesProblems(rules);
  const dirty = !sameRules(rules, saved.rules);
  const set = (patch: Partial<EmailRules>) => setRules((current) => ({ ...current, ...patch }));
  const codes = selectableCodes(categories, Object.keys(rules.categories), false);
  const name = (label: string, ...parts: string[]) => parts.some((part) => problems[part])
    ? <span className="inline-flex items-center gap-1.5">{label}<StatusPill tone="red">{t('Incomplete')}</StatusPill></span> : label;
  const team = rules.categories[tab] ?? EMPTY_TEAM;
  const setTeam = (patch: Partial<EmailTeam>) => set({ categories: { ...rules.categories, [tab]: { ...team, ...patch } } });

  return <Card title={t('Email rules')} icon={MailQuestion}
    subtitle={saved.updated_at ? t('Last changed {0}{1}', formatDateTime(saved.updated_at), saved.updated_by_email ? t(' by {0}', saved.updated_by_email) : '') : t('The rules this platform came with')}>
    <div className="flex flex-col gap-6">
      <Segmented label={t('Part of the rules')} value={tab} onChange={setTab} className="self-start" options={[
        { id: 'general', label: name(t('General'), 'max_replies', 'idle_hours') },
        ...codes.map((code) => ({ id: code, label: name(categoryLabel(categories, code), code) })),
        { id: 'complaint', label: name(t('Complaints'), 'COMPLAINT') },
        { id: 'project', label: t('Projects') },
        { id: 'sorting', label: t('Sorting') },
      ]}/>

      {tab === 'general' ? <>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Select label={t('Language of the answer')} value={rules.language} disabled={disabled} onChange={(event) => set({ language: event.target.value as EmailRules['language'] })}
            options={[{ value: 'id_or_en', label: t('Indonesian or English, like the mail') }, { value: 'en', label: t('Always English') }]}/>
          <Select label={t('Wording')} value={rules.wording} disabled={disabled} onChange={(event) => set({ wording: event.target.value as EmailRules['wording'] })}
            options={[{ value: 'ai', label: t('The AI writes each answer') }, { value: 'fixed', label: t('Fixed text with the questions filled in') }]}/>
          <Input label={t('Most answers in one thread')} type="number" min={1} max={5} value={Number.isNaN(rules.max_replies) ? '' : rules.max_replies} disabled={disabled} error={problems.max_replies} onChange={(event) => set({ max_replies: event.target.valueAsNumber })}/>
          <Input label={t('Hours to wait for the customer')} type="number" min={1} max={168} value={Number.isNaN(rules.idle_hours) ? '' : rules.idle_hours} disabled={disabled} error={problems.idle_hours}
            hint={t('Then forwarded as it is')} onChange={(event) => set({ idle_hours: event.target.valueAsNumber })}/>
        </div>
        <Toggle checked={rules.stop_after_staff} disabled={disabled} onChange={(stop_after_staff) => set({ stop_after_staff })}
          label={t('Stop when a colleague answers in the thread')}/>
        <Copies id="cc-all" name={t('CC on every answer')} list={rules.cc} canEdit={canEdit} busy={save.isPending} onChange={(cc) => set({ cc })}/>
        <Textarea label={t('Guidance for the AI')} rows={4} maxLength={3000} value={rules.guidance} disabled={disabled}
          onChange={(event) => set({ guidance: event.target.value })}/>
      </>
      : tab === 'complaint' ? <>
        <p className="m-0 text-body text-muted">{t('Forwarded at once. The answer asks for these details.')}</p>
        <Questions list={rules.complaint.questions} error={problems.COMPLAINT} disabled={disabled} canEdit={canEdit} onChange={(questions) => set({ complaint: { ...rules.complaint, questions } })}/>
        <Textarea label={t('Guidance')} rows={3} maxLength={1500} value={rules.complaint.guidance} disabled={disabled} onChange={(event) => set({ complaint: { ...rules.complaint, guidance: event.target.value } })}/>
      </>
      : tab === 'project' ? <>
        <Toggle checked={rules.project.on} disabled={disabled} onChange={(on) => set({ project: { ...rules.project, on } })}
          label={t('Send project enquiries to the Projects PIC')}/>
        <Textarea label={t('What counts as a project')} rows={4} maxLength={1000} value={rules.project.description} disabled={disabled || !rules.project.on}
          onChange={(event) => set({ project: { ...rules.project, description: event.target.value } })}/>
        <Copies id="cc-project" name="CC" list={rules.project.cc} canEdit={canEdit} busy={save.isPending || !rules.project.on}
          onChange={(cc) => set({ project: { ...rules.project, cc } })}/>
      </>
      : tab === 'sorting' ? <Textarea label={t('How email is sorted')} rows={9} maxLength={4000} value={rules.sorting} disabled={disabled}
          hint={t('One rule per line, naming the category code')} onChange={(event) => set({ sorting: event.target.value })}/>
      : <>
        {levels[tab] !== 'reply' && <Alert tone="info" title={t('No answer is sent: this category is not set to Forward and reply under Setup')}/>}
        <TeamFields code={tab} team={team} error={problems[tab]} canEdit={canEdit} busy={save.isPending} onChange={setTeam}/>
      </>}

      {canEdit
        ? <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-4">
            <Button variant="commit" disabled={disabled || !dirty || Object.keys(problems).length > 0} onClick={() => save.mutate(rules)}>{save.isPending ? t('Saving…') : t('Save email rules')}</Button>
            <Button variant="outline" disabled={disabled || !dirty} onClick={() => setRules(saved.rules)}>{t('Discard changes')}</Button>
            <Button variant="ghost" className="ml-auto" disabled={disabled || (!dirty && sameRules(saved.rules, saved.defaults))} onClick={() => setResetting(true)}>{t('Restore original rules')}</Button>
          </div>
        : <Locked>{t('Only a super admin or rule editor can change the email rules.')}</Locked>}
    </div>
    {resetting && <ConfirmDialog title={t('Restore the original email rules?')} body={t('Every question, copied address and text on these tabs goes back to what this platform came with. The addresses you added are removed.')}
      confirmLabel={t('Restore rules')} busy={save.isPending} onConfirm={() => save.mutate(null)} onCancel={() => setResetting(false)}/>}
  </Card>;
}

function Copies({ id, name, list, canEdit, busy, onChange }: {
  id: string; name: string; list: string[]; canEdit: boolean; busy: boolean; onChange(next: string[]): void;
}) {
  const [draft, setDraft] = useState('');
  const [found, setFound] = useState<string>();
  return <AddressList id={id} name={name} empty={t('Nobody')} max={MAX_COPIES} addresses={list} draft={draft} problem={found} canEdit={canEdit} busy={busy}
    onDraft={(value) => { setDraft(value); setFound(undefined); }} onRemove={(address) => onChange(list.filter((entry) => entry !== address))}
    onAdd={() => {
      const wrong = copyProblem(draft, list);
      setFound(wrong ?? undefined);
      if (!wrong) { onChange([...list, normalizeAddress(draft)]); setDraft(''); }
    }}/>;
}

/** The details to ask for, in the order they are asked. All that are missing go in one mail. */
/** Switch, name, both wordings and the row buttons, on one line from 1024px. */
const QUESTION_ROW = 'lg:grid-cols-[36px_minmax(0,0.7fr)_minmax(0,1fr)_minmax(0,1fr)_84px]';

function Questions({ list, error, disabled, canEdit, onChange }: {
  list: EmailQuestion[]; error?: string; disabled: boolean; canEdit: boolean; onChange(next: EmailQuestion[]): void;
}) {
  const [name, setName] = useState('');
  const change = (index: number, patch: Partial<EmailQuestion>) => onChange(list.map((entry, at) => at === index ? { ...entry, ...patch } : entry));
  const add = () => {
    if (!name.trim()) return;
    onChange([...list, { key: questionKey(name, list.map((entry) => entry.key)), label: name.trim(), ask: { id: '', en: '' }, on: true }]);
    setName('');
  };
  return <section aria-label={t('Questions')} className="flex flex-col gap-2">
    <span className="text-label text-ink">{t('Questions')}</span>
    {list.length > 0 && <div aria-hidden="true" className={cn('hidden gap-2 text-small text-muted lg:grid', QUESTION_ROW)}>
      <span/><span>{t('Detail')}</span><span>{t('Asked in Indonesian')}</span><span>{t('Asked in English')}</span>
    </div>}
    {list.length > 0 && <ol className="m-0 flex list-none flex-col gap-2 p-0 max-lg:gap-4">
      {list.map((entry, index) => <li key={entry.key} className={cn('grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2', QUESTION_ROW)}>
        <Toggle checked={entry.on} disabled={disabled} ariaLabel={t('Ask for {0}', entry.label || t('this detail'))} onChange={(on) => change(index, { on })}/>
        <Input compact aria-label={t('Name of the detail')} value={entry.label} maxLength={80} disabled={disabled} className="font-medium"
          onChange={(event) => change(index, { label: event.target.value })}/>
        <Input compact aria-label={t('How {0} is asked in Indonesian', entry.label)} title={t('Indonesian')} placeholder="alamat pengiriman" value={entry.ask.id} maxLength={200} disabled={disabled} className="max-lg:col-start-2" onChange={(event) => change(index, { ask: { ...entry.ask, id: event.target.value } })}/>
        <Input compact aria-label={t('How {0} is asked in English', entry.label)} title={t('English')} placeholder="the delivery address" value={entry.ask.en} maxLength={200} disabled={disabled} className="max-lg:col-start-2" onChange={(event) => change(index, { ask: { ...entry.ask, en: event.target.value } })}/>
        {canEdit && <span className="flex shrink-0 items-center max-lg:col-start-2">
          <IconButton icon={ArrowUp} variant="ghost" size={28} label={t('Move {0} up', entry.label)} disabled={disabled || index === 0} onClick={() => onChange(moved(list, index, index - 1))}/>
          <IconButton icon={ArrowDown} variant="ghost" size={28} label={t('Move {0} down', entry.label)} disabled={disabled || index === list.length - 1} onClick={() => onChange(moved(list, index, index + 1))}/>
          <IconButton icon={Trash2} variant="ghost" size={28} label={t('Remove {0}', entry.label)} disabled={disabled} onClick={() => onChange(list.filter((_, at) => at !== index))}/>
        </span>}
      </li>)}
    </ol>}
    {!list.length && <p className="m-0 text-small text-muted">{t('None: the mail is acknowledged and forwarded.')}</p>}
    {error && <span role="alert" className="text-small text-status-red">{error}</span>}
    {canEdit && list.length < MAX_QUESTIONS && <div className="flex flex-wrap items-center gap-2">
      <Input aria-label={t('Name of the new detail')} placeholder={t('Delivery address')} value={name} maxLength={80} disabled={disabled} className="min-w-0 flex-1 sm:max-w-sm"
        onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } }}/>
      <Button variant="outline" size="lg" icon={Plus} disabled={disabled || !name.trim()} onClick={add}>{t('Add question')}</Button>
    </div>}
  </section>;
}

type Preview = {
  category: string; others_reason: string | null; flags: string[] | null; is_complaint: boolean; language: string; summary: string | null;
  level: EmailLevel | null; reply: string | null; generated: boolean; problems: string[]; cc: string[];
  forwarded: boolean; routing_key: string | null; pic_name: string | null; collecting: boolean; collected: string | null;
};

/** One mail through the saved rules. The server stores and sends nothing. */
export function TryCard() {
  const [mail, setMail] = useState({ from_name: '', subject: '', text: '' });
  const run = useMutation({ mutationFn: () => api<{ data: Preview }>('/settings/email-channel/preview', { method: 'POST', body: JSON.stringify(mail) }) });
  const result = run.data?.data;
  // A result belongs to the mail it was made from.
  useEffect(() => { run.reset(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [mail]);
  const set = (patch: Partial<typeof mail>) => setMail((current) => ({ ...current, ...patch }));
  return <Card title={t('Try an email')} subtitle={t('Nothing is stored or sent')} icon={FlaskConical}>
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Input label={t('Sender\'s name')} value={mail.from_name} maxLength={100} onChange={(event) => set({ from_name: event.target.value })}/>
        <Input label={t('Subject')} value={mail.subject} maxLength={300} onChange={(event) => set({ subject: event.target.value })}/>
      </div>
      <Textarea label={t('Mail')} rows={6} value={mail.text} maxLength={8000} onChange={(event) => set({ text: event.target.value })}/>
      <div><Button variant="outline" loading={run.isPending} disabled={run.isPending || !mail.text.trim()} onClick={() => run.mutate()}>{run.isPending ? t('Reading…') : t('Try this email')}</Button></div>
      {run.isError && <Alert tone="critical" title={t('The mail could not be tried')}>{problem(run.error)}</Alert>}
      {result && <div className="flex flex-col gap-3 border-t border-hairline pt-4" role="status">
        <div className="flex flex-wrap items-center gap-1.5 text-small text-muted">
          <StatusPill tone={categoryTone(result.category)}>{result.category}</StatusPill>
          {result.is_complaint && <StatusPill tone="amber">{t('Complaint')}</StatusPill>}
          {(result.flags ?? []).map((flag) => <StatusPill key={flag} tone="red">{flagLabel(flag)}</StatusPill>)}
          <span>{languageLabel(result.language)}</span>{result.others_reason && <span>· {othersReasonLabel(result.others_reason)}</span>}
        </div>
        {result.summary && <p className="m-0 text-small text-muted">{result.summary}</p>}
        {result.reply
          ? <div className="rounded-lg border border-hairline">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-hairline px-3 py-2 text-small text-muted">
                <span className="min-w-0 flex-1 break-all">{result.cc.length ? t('Cc {0}', result.cc.join(', ')) : t('Nobody copied')}</span>
                <span>{result.generated ? t('Written by the AI') : t('Fixed text')}</span>
                {result.level !== 'reply' && <StatusPill tone="amber">{t('Would not be sent')}</StatusPill>}
              </div>
              <p className="m-0 whitespace-pre-wrap break-words p-3 text-body leading-relaxed text-ink">{result.reply}</p>
            </div>
          : <p className="m-0 text-body text-ink">{t('No answer is sent.')}</p>}
        {result.problems.length > 0 && <p className="m-0 text-small text-muted">{t('The AI\'s answer was replaced by the fixed text:')}{' '}{result.problems.join('; ')}.</p>}
        <p className="m-0 text-body text-ink">{result.collecting ? t('Not forwarded yet: the assistant waits for the details it asked for.')
          : !result.forwarded || !result.level ? t('Not forwarded to anyone.')
          : result.pic_name ? t('Forwarded to {0} ({1}).', result.pic_name, result.routing_key ?? result.category) : t('To be forwarded, but no active PIC is on that team.')}</p>
        {result.collected && <p className="m-0 whitespace-pre-wrap text-small text-muted">{result.collected}</p>}
      </div>}
    </div>
  </Card>;
}
