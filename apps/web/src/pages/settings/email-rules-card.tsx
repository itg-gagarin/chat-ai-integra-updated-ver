import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, FlaskConical, MailQuestion, Plus, Trash2 } from 'lucide-react';
import { Alert, Button, Card, ConfirmDialog, IconButton, Input, Locked, Select, Segmented, StatusPill, Textarea, Toggle, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { categoryLabel, selectableCodes } from '../../categories';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { useCategories } from '../../use-categories';
import { categoryTone, flagLabel, languageLabel, othersReasonLabel } from '../conversation-thread';
import { AddressList } from './address-list';
import type { EmailLevel } from './email-channel';
import {
  EMPTY_TEAM, FLOWS, MAX_COPIES, MAX_QUESTIONS, copyProblem, moved, questionKey, rulesProblems, sameRules,
  type EmailQuestion, type EmailRules, type EmailTeam,
} from './email-rules';
import { normalizeAddress } from './forward-recipients';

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
  if (query.isPending) return <Card title="Email rules" icon={MailQuestion}><div className="text-body text-muted" role="status">Loading…</div></Card>;
  if (!saved) return <Alert tone="critical" title="The email rules could not be loaded">{problem(query.error)}</Alert>;
  return <>
    <RulesForm key={saved.updated_at ?? 'shipped'} saved={saved} levels={levels} canEdit={canEdit}/>
    {canEdit && <TryCard/>}
  </>;
}

function RulesForm({ saved, levels, canEdit }: { saved: Saved; levels: Record<string, EmailLevel>; canEdit: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const categories = useCategories();
  const [rules, setRules] = useState(saved.rules);
  const [tab, setTab] = useState('general');
  const [resetting, setResetting] = useState(false);
  const save = useMutation({
    mutationFn: (next: EmailRules | null) => api<{ data: Saved }>('/settings/email-channel/rules', { method: 'POST', body: JSON.stringify({ rules: next }) }),
    onSuccess: (result) => { setResetting(false); setRules(result.data.rules); client.setQueryData(KEY, result); toast({ title: 'Email rules saved', body: 'They apply to the next mail.' }); },
    onError: (cause) => { setResetting(false); toast({ tone: 'error', title: 'Email rules not saved', body: problem(cause) }); },
  });
  const disabled = !canEdit || save.isPending;
  const problems = rulesProblems(rules);
  const dirty = !sameRules(rules, saved.rules);
  const set = (patch: Partial<EmailRules>) => setRules((current) => ({ ...current, ...patch }));
  const codes = selectableCodes(categories, Object.keys(rules.categories), false);
  const name = (label: string, ...parts: string[]) => parts.some((part) => problems[part])
    ? <span className="inline-flex items-center gap-1.5">{label}<StatusPill tone="red">Incomplete</StatusPill></span> : label;
  const team = rules.categories[tab] ?? EMPTY_TEAM;
  const setTeam = (patch: Partial<EmailTeam>) => set({ categories: { ...rules.categories, [tab]: { ...team, ...patch } } });

  return <Card title="Email rules" icon={MailQuestion}
    subtitle={saved.updated_at ? `Last changed ${formatDateTime(saved.updated_at)}${saved.updated_by_email ? ` by ${saved.updated_by_email}` : ''}` : 'The rules this platform came with'}>
    <div className="flex flex-col gap-4">
      <Segmented label="Part of the rules" value={tab} onChange={setTab} className="self-start" options={[
        { id: 'general', label: name('General', 'max_replies', 'idle_hours') },
        ...codes.map((code) => ({ id: code, label: name(categoryLabel(categories, code), code) })),
        { id: 'complaint', label: name('Complaints', 'COMPLAINT') },
        { id: 'project', label: 'Projects' },
        { id: 'sorting', label: 'Sorting' },
      ]}/>

      {tab === 'general' ? <>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Select label="Language of the answer" value={rules.language} disabled={disabled} onChange={(event) => set({ language: event.target.value as EmailRules['language'] })}
            options={[{ value: 'id_or_en', label: 'Indonesian for Indonesian mail, else English' }, { value: 'en', label: 'Always English' }]}/>
          <Select label="Wording" value={rules.wording} disabled={disabled} onChange={(event) => set({ wording: event.target.value as EmailRules['wording'] })}
            hint="A written answer that breaks a rule is replaced by the fixed text."
            options={[{ value: 'ai', label: 'The AI writes each answer' }, { value: 'fixed', label: 'Fixed text with the questions filled in' }]}/>
          <Input label="Most answers in one thread" type="number" min={1} max={5} value={Number.isNaN(rules.max_replies) ? '' : rules.max_replies} disabled={disabled} error={problems.max_replies}
            hint="With the last one the enquiry goes to the PIC, complete or not." onChange={(event) => set({ max_replies: event.target.valueAsNumber })}/>
          <Input label="Hours to wait for the customer" type="number" min={1} max={168} value={Number.isNaN(rules.idle_hours) ? '' : rules.idle_hours} disabled={disabled} error={problems.idle_hours}
            hint="Without an answer by then, what was collected goes to the PIC." onChange={(event) => set({ idle_hours: event.target.valueAsNumber })}/>
        </div>
        <Toggle checked={rules.stop_after_staff} disabled={disabled} onChange={(stop_after_staff) => set({ stop_after_staff })}
          label="Stop when a colleague is in the thread" hint="The assistant no longer answers there; new mail still goes to the PIC."/>
        <Copies id="cc-all" name="Copied on every answer" list={rules.cc} canEdit={canEdit} busy={save.isPending} onChange={(cc) => set({ cc })}
          hint="On top of each team's own list. Customers see these addresses."/>
        <Textarea label="Guidance for every answer" rows={4} maxLength={3000} value={rules.guidance} disabled={disabled}
          hint="Tone, words to use or avoid. Leave empty for none." onChange={(event) => set({ guidance: event.target.value })}/>
      </>
      : tab === 'complaint' ? <>
        <p className="m-0 text-body text-muted">A complaint about goods goes to the PIC with the first mail. The one answer asks for these details, so the PIC has them when the customer replies.</p>
        <Questions list={rules.complaint.questions} error={problems.COMPLAINT} disabled={disabled} canEdit={canEdit} onChange={(questions) => set({ complaint: { ...rules.complaint, questions } })}/>
        <Textarea label="Guidance" rows={3} maxLength={1500} value={rules.complaint.guidance} disabled={disabled} onChange={(event) => set({ complaint: { ...rules.complaint, guidance: event.target.value } })}/>
      </>
      : tab === 'project' ? <>
        <Toggle checked={rules.project.on} disabled={disabled} onChange={(on) => set({ project: { ...rules.project, on } })}
          label="Send project enquiries to their own team" hint="The Projects team under PIC directory. Without a PIC there, the general Sales PIC receives them."/>
        <Textarea label="What counts as a project" rows={4} maxLength={1000} value={rules.project.description} disabled={disabled || !rules.project.on}
          onChange={(event) => set({ project: { ...rules.project, description: event.target.value } })}/>
        <Copies id="cc-project" name="Copied on project answers" list={rules.project.cc} canEdit={canEdit} busy={save.isPending || !rules.project.on}
          onChange={(cc) => set({ project: { ...rules.project, cc } })} hint="Instead of the Sales list. Customers see these addresses."/>
      </>
      : tab === 'sorting' ? <Textarea label="How email is sorted" rows={9} maxLength={4000} value={rules.sorting} disabled={disabled}
          hint="Added to the category descriptions in Category routing, for email only. One rule per line, naming the category code." onChange={(event) => set({ sorting: event.target.value })}/>
      : <>
        {levels[tab] !== 'reply' && <Alert tone="info" title="No answer is sent for this category">
          Set it to “Forward and reply” under What email may do. Until then these rules only decide what is collected and forwarded.
        </Alert>}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Select label="Flow" value={team.flow} options={FLOWS} disabled={disabled} onChange={(event) => setTeam({ flow: event.target.value as EmailTeam['flow'] })}/>
          <Input label="Signed as" value={team.signature} maxLength={80} placeholder="Sales Support Team" disabled={disabled} onChange={(event) => setTeam({ signature: event.target.value })}/>
        </div>
        <Questions key={tab} list={team.questions} error={problems[tab]} disabled={disabled} canEdit={canEdit} onChange={(questions) => setTeam({ questions })}/>
        <Copies key={`cc-${tab}`} id="cc-team" name="Copied on this team's answers" list={team.cc} canEdit={canEdit} busy={save.isPending} onChange={(cc) => setTeam({ cc })}
          hint="Customers see these addresses."/>
        <Toggle checked={team.cc_pic} disabled={disabled} onChange={(cc_pic) => setTeam({ cc_pic })} label="Copy the PIC as well" hint="The PIC who receives the forward. Never on confidential matters."/>
        <Textarea label="Guidance" rows={3} maxLength={1500} value={team.guidance} disabled={disabled} hint="How this team answers, on top of the general guidance." onChange={(event) => setTeam({ guidance: event.target.value })}/>
      </>}

      {canEdit
        ? <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-4">
            <Button variant="commit" disabled={disabled || !dirty || Object.keys(problems).length > 0} onClick={() => save.mutate(rules)}>{save.isPending ? 'Saving…' : 'Save email rules'}</Button>
            <Button variant="outline" disabled={disabled || !dirty} onClick={() => setRules(saved.rules)}>Discard changes</Button>
            <Button variant="ghost" className="ml-auto" disabled={disabled || (!dirty && sameRules(saved.rules, saved.defaults))} onClick={() => setResetting(true)}>Restore original rules</Button>
          </div>
        : <Locked>Only a super admin or rule editor can change the email rules.</Locked>}
    </div>
    {resetting && <ConfirmDialog title="Restore the original email rules?" body="Every question, copied address and text on these tabs goes back to what this platform came with. The addresses you added are removed."
      confirmLabel="Restore rules" busy={save.isPending} onConfirm={() => save.mutate(null)} onCancel={() => setResetting(false)}/>}
  </Card>;
}

function Copies({ id, name, hint, list, canEdit, busy, onChange }: {
  id: string; name: string; hint: string; list: string[]; canEdit: boolean; busy: boolean; onChange(next: string[]): void;
}) {
  const [draft, setDraft] = useState('');
  const [found, setFound] = useState<string>();
  return <AddressList id={id} name={name} hint={hint} empty="Nobody yet." max={MAX_COPIES} addresses={list} draft={draft} problem={found} canEdit={canEdit} busy={busy}
    onDraft={(value) => { setDraft(value); setFound(undefined); }} onRemove={(address) => onChange(list.filter((entry) => entry !== address))}
    onAdd={() => {
      const wrong = copyProblem(draft, list);
      setFound(wrong ?? undefined);
      if (!wrong) { onChange([...list, normalizeAddress(draft)]); setDraft(''); }
    }}/>;
}

/** The details to ask for, in the order they are asked. All that are missing go in one mail. */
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
  return <section aria-label="Questions" className="flex flex-col gap-2">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <span className="text-label text-ink">Questions</span>
      <span className="text-caption text-muted tabular-nums">{list.filter((entry) => entry.on).length} on, {list.length} of {MAX_QUESTIONS}</span>
    </div>
    <p className="m-0 text-small text-muted">Asked together in one mail, in this order, leaving out what the customer already wrote. Each wording completes “could you share …”.</p>
    {list.length > 0 && <ol className="m-0 flex list-none flex-col gap-2 p-0">
      {list.map((entry, index) => <li key={entry.key} className="flex flex-col gap-3 rounded-md border border-hairline p-3">
        <div className="flex items-center gap-2">
          <Toggle checked={entry.on} disabled={disabled} ariaLabel={`Ask for ${entry.label || 'this detail'}`} onChange={(on) => change(index, { on })}/>
          <Input compact aria-label="Name of the detail" value={entry.label} maxLength={80} disabled={disabled} wrapperClassName="min-w-0 flex-1" className="min-w-0 flex-1 font-medium"
            onChange={(event) => change(index, { label: event.target.value })}/>
          {canEdit && <span className="flex shrink-0 items-center">
            <IconButton icon={ArrowUp} variant="ghost" size={28} label={`Move ${entry.label} up`} disabled={disabled || index === 0} onClick={() => onChange(moved(list, index, index - 1))}/>
            <IconButton icon={ArrowDown} variant="ghost" size={28} label={`Move ${entry.label} down`} disabled={disabled || index === list.length - 1} onClick={() => onChange(moved(list, index, index + 1))}/>
            <IconButton icon={Trash2} variant="ghost" size={28} label={`Remove ${entry.label}`} disabled={disabled} onClick={() => onChange(list.filter((_, at) => at !== index))}/>
          </span>}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input compact label="In Indonesian" placeholder="alamat pengiriman" value={entry.ask.id} maxLength={200} disabled={disabled} onChange={(event) => change(index, { ask: { ...entry.ask, id: event.target.value } })}/>
          <Input compact label="In English" placeholder="the delivery address" value={entry.ask.en} maxLength={200} disabled={disabled} onChange={(event) => change(index, { ask: { ...entry.ask, en: event.target.value } })}/>
        </div>
      </li>)}
    </ol>}
    {!list.length && <p className="m-0 text-small text-muted">No questions: the mail is acknowledged and forwarded.</p>}
    {error && <span role="alert" className="text-small text-status-red">{error}</span>}
    {canEdit && list.length < MAX_QUESTIONS && <div className="flex flex-wrap items-center gap-2">
      <Input aria-label="Name of the new detail" placeholder="Delivery address" value={name} maxLength={80} disabled={disabled} className="min-w-0 flex-1 sm:max-w-sm"
        onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } }}/>
      <Button variant="outline" size="lg" icon={Plus} disabled={disabled || !name.trim()} onClick={add}>Add question</Button>
    </div>}
  </section>;
}

type Preview = {
  category: string; others_reason: string | null; flags: string[] | null; is_complaint: boolean; language: string; summary: string | null;
  level: EmailLevel | null; reply: string | null; generated: boolean; problems: string[]; cc: string[];
  forwarded: boolean; routing_key: string | null; pic_name: string | null; collecting: boolean; collected: string | null;
};

/** One mail through the saved rules. The server stores and sends nothing. */
function TryCard() {
  const [mail, setMail] = useState({ from_name: '', subject: '', text: '' });
  const run = useMutation({ mutationFn: () => api<{ data: Preview }>('/settings/email-channel/preview', { method: 'POST', body: JSON.stringify(mail) }) });
  const result = run.data?.data;
  // A result belongs to the mail it was made from.
  useEffect(() => { run.reset(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [mail]);
  const set = (patch: Partial<typeof mail>) => setMail((current) => ({ ...current, ...patch }));
  return <Card title="Try an email" subtitle="What the saved rules would do with it. Nothing is stored or sent." icon={FlaskConical}>
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Input label="Sender's name" value={mail.from_name} maxLength={100} onChange={(event) => set({ from_name: event.target.value })}/>
        <Input label="Subject" value={mail.subject} maxLength={300} onChange={(event) => set({ subject: event.target.value })}/>
      </div>
      <Textarea label="Mail" rows={6} value={mail.text} maxLength={8000} onChange={(event) => set({ text: event.target.value })}/>
      <div><Button variant="outline" loading={run.isPending} disabled={run.isPending || !mail.text.trim()} onClick={() => run.mutate()}>{run.isPending ? 'Reading…' : 'Try this email'}</Button></div>
      {run.isError && <Alert tone="critical" title="The mail could not be tried">{problem(run.error)}</Alert>}
      {result && <div className="flex flex-col gap-3 border-t border-hairline pt-4" role="status">
        <div className="flex flex-wrap items-center gap-1.5 text-small text-muted">
          <StatusPill tone={categoryTone(result.category)}>{result.category}</StatusPill>
          {result.is_complaint && <StatusPill tone="amber">Complaint</StatusPill>}
          {(result.flags ?? []).map((flag) => <StatusPill key={flag} tone="red">{flagLabel(flag)}</StatusPill>)}
          <span>{languageLabel(result.language)}</span>{result.others_reason && <span>· {othersReasonLabel(result.others_reason)}</span>}
        </div>
        {result.summary && <p className="m-0 text-small text-muted">{result.summary}</p>}
        {result.reply
          ? <div className="rounded-lg border border-hairline">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-hairline px-3 py-2 text-small text-muted">
                <span className="min-w-0 flex-1 break-all">{result.cc.length ? `Cc ${result.cc.join(', ')}` : 'Nobody copied'}</span>
                <span>{result.generated ? 'Written by the AI' : 'Fixed text'}</span>
                {result.level !== 'reply' && <StatusPill tone="amber">Would not be sent</StatusPill>}
              </div>
              <p className="m-0 whitespace-pre-wrap break-words p-3 text-body leading-relaxed text-ink">{result.reply}</p>
            </div>
          : <p className="m-0 text-body text-ink">No answer is sent.</p>}
        {result.problems.length > 0 && <p className="m-0 text-small text-muted">The AI's answer was replaced by the fixed text: {result.problems.join('; ')}.</p>}
        <p className="m-0 text-body text-ink">{result.collecting ? 'Not forwarded yet: the assistant waits for the details it asked for.'
          : !result.forwarded || !result.level ? 'Not forwarded to anyone.'
          : result.pic_name ? `Forwarded to ${result.pic_name} (${result.routing_key ?? result.category}).` : 'To be forwarded, but no active PIC is on that team.'}</p>
        {result.collected && <p className="m-0 whitespace-pre-wrap text-small text-muted">{result.collected}</p>}
      </div>}
    </div>
  </Card>;
}
