import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Eye, FilePlus2, Lightbulb, PenLine, X } from 'lucide-react';
import {
  Alert, Button, ButtonLink, Card, Empty, Select, StatusPill, Textarea, Toggle, categoryTone,
} from '../components';
import { api } from '../lib';
import { useToast } from '../toast';
import { othersReasonName } from './inbox/manual-label';
import {
  discriminatorLine, formPayload, formProblems, initialForm, needsTest, suggestionState, targetLabel,
  type Label, type Suggestion, type SuggestionForm, type SuggestionList, type SuggestionPreview, type Wording,
} from './label-suggestions';

const LANGUAGES = [{ value: 'id', label: 'Indonesian' }, { value: 'en', label: 'English' }, { value: 'zh', label: 'Chinese' }];

/**
 * The Suggestions tab (docs/MANUAL-LABELING-PLAN.md, Tahap D): AI -> human pairs that keep coming
 * back among the approved corrections, proposed as additions to the category policy. Everything is
 * edited before it is added, and adding writes a DRAFT of Category routing; publishing stays there.
 */
export function SuggestionsPanel() {
  const [showHidden, setShowHidden] = useState(false);
  const list = useQuery({
    queryKey: ['label-suggestions', { showHidden }],
    queryFn: () => api<{ data: SuggestionList }>(`/label-suggestions${showHidden ? '?include_hidden=true' : ''}`),
  });
  const data = list.data?.data;

  return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center gap-3">
      <p className="m-0 min-w-0 flex-1 text-body text-muted">
        Corrections that keep repeating the same change, from {data?.threshold ?? 3} approved corrections of the same pair. Add them to a draft of Category routing; publish from there.
      </p>
      <Toggle checked={showHidden} onChange={setShowHidden} label={`Show dismissed${data?.hidden ? ` (${data.hidden})` : ''}`}/>
    </div>
    <Alert tone="warning" title="This text becomes part of the classifier's policy prompt">
      Every message is classified against what you add here. Phone numbers, emails and links are already masked, names are not: remove names and anything private before adding.
    </Alert>
    {list.isPending ? <Card className="p-6 text-small text-muted" role="status">Loading suggestions…</Card>
      : list.isError ? <Card><Empty title="Suggestions unavailable" body={list.error.message}/></Card>
      : !data?.groups.length ? <Card><Empty icon={Lightbulb} title="No suggestions yet"
          body={`A suggestion appears when ${data?.threshold ?? 3} approved corrections change the AI's label in the same way.`}/></Card>
      : data.groups.map((suggestion) => <SuggestionCard key={`${suggestion.id}-${suggestion.status}-${suggestion.count}`} suggestion={suggestion}/>)}
  </div>;
}

function LabelPills({ label }: { label: Label }) {
  return <span className="inline-flex items-center gap-1">
    <StatusPill tone={categoryTone(label.category)}>{label.category}</StatusPill>
    {label.others_reason && <span className="text-small text-muted">{othersReasonName(label.others_reason)}</span>}
  </span>;
}

function SuggestionCard({ suggestion }: { suggestion: Suggestion }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const [form, setForm] = useState<SuggestionForm>(() => initialForm(suggestion));
  const [preview, setPreview] = useState<SuggestionPreview | null>(null);
  const [busy, setBusy] = useState<'wording' | 'preview' | 'add' | 'dismiss' | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const state = suggestionState(suggestion);
  const discriminator = suggestion.proposes.discriminator;
  const base = `/label-suggestions/${suggestion.id}`;

  /** Any edit makes the preview stale: it must be looked at again before adding. */
  const edit = (change: (current: SuggestionForm) => SuggestionForm) => { setForm(change); setPreview(null); };
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['label-suggestions'] });
  const fail = (title: string, cause: unknown) => toast({ tone: 'error', title, body: cause instanceof Error ? cause.message : String(cause) });

  const draftWording = async () => {
    setBusy('wording');
    try {
      const wording = (await api<{ data: Wording }>(`${base}/wording`, { method: 'POST' })).data;
      edit((current) => ({ ...current, why: wording.why, test: wording.test }));
      toast({ title: 'Wording drafted', body: wording.source === 'model' ? 'Check and edit it before adding.' : 'The model was unavailable, so it was built from the staff notes. Check and edit it.' });
      await refresh();
    } catch (cause) { fail('Could not draft the wording', cause); } finally { setBusy(null); }
  };

  const check = () => {
    const found = formProblems(form);
    setProblems(found);
    return found.length === 0;
  };

  const showPreview = async () => {
    if (!check()) return;
    setBusy('preview');
    try { setPreview((await api<{ data: SuggestionPreview }>(`${base}/preview`, { method: 'POST', body: JSON.stringify(formPayload(form, suggestion)) })).data); }
    catch (cause) { fail('Could not preview the addition', cause); } finally { setBusy(null); }
  };

  const add = async () => {
    if (!preview?.valid || !check()) return;
    setBusy('add');
    try {
      const result = (await api<{ data: { draft_version: number; created_draft: boolean } }>(`${base}/add`, { method: 'POST', body: JSON.stringify(formPayload(form, suggestion)) })).data;
      toast({ title: `Added to draft v${result.draft_version}`, body: 'Review and publish it in Category routing. Nothing is live yet.', action: { label: 'Open Category routing', run: () => navigate('/rules') } });
      setPreview(null);
      await refresh();
    } catch (cause) { fail('Could not add to the draft policy', cause); } finally { setBusy(null); }
  };

  const dismiss = async () => {
    setBusy('dismiss');
    try {
      await api(`${base}/dismiss`, { method: 'POST' });
      toast({ title: 'Suggestion dismissed', body: 'It comes back if more corrections of this pair are approved.' });
      await refresh();
    } catch (cause) { fail('Could not dismiss the suggestion', cause); } finally { setBusy(null); }
  };

  return <Card padding={16} title={<span className="inline-flex flex-wrap items-center gap-1.5">
      <span className="text-small font-normal text-muted">AI</span><LabelPills label={suggestion.ai}/>
      <ArrowRight size={14} aria-hidden="true" className="text-muted"/><span className="sr-only">corrected to</span>
      <LabelPills label={suggestion.human}/>
    </span>}
    subtitle={`${suggestion.count.toLocaleString()} approved corrections${suggestion.evaluation ? ` · the latest evaluation still got ${suggestion.evaluation.still_wrong} of ${suggestion.evaluation.evaluated} wrong` : ''}`}
    actions={<div className="flex items-center gap-2">
      {state && <StatusPill tone={state.tone}>{state.label}</StatusPill>}
      {suggestion.status !== 'dismissed' && <Button variant="ghost" size="sm" icon={X} disabled={Boolean(busy)} onClick={() => void dismiss()}>{busy === 'dismiss' ? 'Dismissing…' : 'Dismiss'}</Button>}
    </div>}>
    <div className="flex flex-col gap-4">
      {suggestion.notes.length > 0 && <div className="text-small text-muted"><span className="font-medium text-ink">Staff notes:</span> {suggestion.notes.join(' · ')}</div>}

      <div className="flex flex-col gap-1">
        <div className="text-label text-muted">Proposed addition</div>
        <p className="m-0 text-body text-ink">
          Examples under the {suggestion.proposes.definition} definition
          {discriminator ? `, and on the ${discriminator.pair.join(' vs ')} discriminator${discriminator.exists ? '' : ' (a new one)'}` : ''}.
        </p>
      </div>

      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-1 text-label text-muted">Example texts (masked; edit or untick before adding)</legend>
        {form.examples.map((example, index) => <div key={example.correction_id ?? index} className="grid gap-2 rounded-md border border-hairline p-3 sm:grid-cols-[auto_minmax(0,1fr)_140px] sm:items-start">
          <Toggle checked={example.include} ariaLabel={`Include example ${index + 1}`}
            onChange={(next) => edit((current) => ({ ...current, examples: current.examples.map((entry, at) => (at === index ? { ...entry, include: next } : entry)) }))}/>
          <Textarea rows={2} aria-label={`Example ${index + 1}`} value={example.text} disabled={!example.include}
            onChange={(event) => { const text = event.target.value; edit((current) => ({ ...current, examples: current.examples.map((entry, at) => (at === index ? { ...entry, text } : entry)) })); }}/>
          <Select compact aria-label={`Language of example ${index + 1}`} value={example.language} options={LANGUAGES} disabled={!example.include}
            onChange={(event) => { const language = event.target.value; edit((current) => ({ ...current, examples: current.examples.map((entry, at) => (at === index ? { ...entry, language } : entry)) })); }}/>
        </div>)}
      </fieldset>

      <Textarea label="Why (shown to the classifier with each example)" rows={2} value={form.why}
        hint="One plain sentence. Draft wording fills it from the examples and staff notes."
        onChange={(event) => { const why = event.target.value; edit((current) => ({ ...current, why })); }}/>
      {needsTest(suggestion) && <Textarea label={`Test question for ${discriminator!.pair.join(' vs ')}`} rows={2} value={form.test}
        hint="Needed for a new discriminator: the question that tells the two categories apart."
        onChange={(event) => { const test = event.target.value; edit((current) => ({ ...current, test })); }}/>}

      {problems.length > 0 && <Alert tone="critical" title="Not ready">{problems.join(' ')}</Alert>}

      {preview && <div className="flex flex-col gap-2 rounded-md border border-hairline p-3 text-small" aria-live="polite">
        <div className="font-medium text-ink">{targetLabel(preview.target)}</div>
        <div className="text-ink">{preview.definition.category} definition: {preview.definition.examples.length} example{preview.definition.examples.length === 1 ? '' : 's'}.</div>
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-muted">
          {preview.definition.examples.map((example) => <li key={example.text}>[{example.language}] “{example.text}” — {example.why}</li>)}
        </ul>
        {discriminatorLine(preview) && <div className="text-ink">{discriminatorLine(preview)}</div>}
        {preview.skipped.length > 0 && <div className="text-muted">Already in the policy, not added again: {preview.skipped.map((text) => `“${text}”`).join(', ')}</div>}
        {!preview.valid && <Alert tone="critical" title="The draft policy would not be valid">{preview.issues.map((issue) => `${issue.path || issue.document}: ${issue.message}`).join('; ')}</Alert>}
      </div>}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" icon={PenLine} loading={busy === 'wording'} disabled={Boolean(busy)} onClick={() => void draftWording()}>
          {busy === 'wording' ? 'Drafting…' : suggestion.wording ? 'Draft wording again' : 'Draft wording'}
        </Button>
        <Button variant="outline" size="sm" icon={Eye} loading={busy === 'preview'} disabled={Boolean(busy)} onClick={() => void showPreview()}>
          {busy === 'preview' ? 'Previewing…' : 'Preview'}
        </Button>
        <Button variant="commit" size="sm" icon={FilePlus2} loading={busy === 'add'} disabled={Boolean(busy) || !preview?.valid}
          title={preview ? undefined : 'Preview first'} onClick={() => void add()}>
          {busy === 'add' ? 'Adding…' : 'Add to draft policy'}
        </Button>
        {suggestion.status === 'added' && <ButtonLink to="/rules" variant="ghost" size="sm" iconRight={ArrowRight}>Open Category routing</ButtonLink>}
        {suggestion.wording && <span className="text-caption text-muted">{suggestion.wording.source === 'model' ? 'Wording drafted by the model' : 'Wording from the staff notes'}</span>}
      </div>
    </div>
  </Card>;
}
