import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Save, Undo2 } from 'lucide-react';
import { Alert, Button, Dialog, Select, Textarea, formatDateTime } from '../../components';
import { categoryLabel, selectableCodes } from '../../categories';
import { useAuth } from '../../auth';
import { isLimited } from '../../departments';
import { ApiError, api } from '../../lib';
import { useToast } from '../../toast';
import { useCategories } from '../../use-categories';
import { describeContent, type ThreadMessage } from '../conversation-thread';
import {
  LABEL_NOTE_MAX_LENGTH, OTHERS_REASON_CHOICES, aiSaid, correctionStatusLabel, initialLabelForm, labelFormProblems, labelPayload, labelledBy,
  type LabelForm, type LabelOptions,
} from './manual-label';
import { t } from '../../i18n/t.ts';

const FORM_ID = 'correct-label-form';

/**
 * "Correct label" (docs/MANUAL-LABELING-PLAN.md, 2026-11-04): a person puts a human label on
 * one customer message, or undoes the one they put there. The label is all that changes; the
 * dialog says so, because the obvious fear is that it re-sends or re-routes something.
 */
export function CorrectLabelDialog({ conversationId, message, onClose }: {
  conversationId: string;
  message: ThreadMessage;
  onClose(): void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const { search } = useLocation();
  const { user } = useAuth();
  const categorization = message.categorization;
  const manual = categorization?.manual_label ?? null;
  const options = useQuery({
    queryKey: ['label-options'],
    queryFn: () => api<{ data: LabelOptions }>('/channels/label-options'),
    staleTime: 5 * 60_000,
  });
  const allCategories = useCategories();
  const [form, setForm] = useState<LabelForm>(() => initialLabelForm(categorization));
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState<'save' | 'undo' | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const noteLimit = options.data?.data.note_max_length ?? LABEL_NOTE_MAX_LENGTH;
  const problems = labelFormProblems(form, noteLimit);
  const shown = (field: keyof LabelForm) => (submitted ? problems[field] : undefined);
  const categories = options.data?.data.categories ?? selectableCodes(allCategories);
  const groups = options.data?.data.product_groups ?? [];
  const reasons = OTHERS_REASON_CHOICES.filter((choice) => !options.data || options.data.data.others_reasons.includes(choice.value));
  const { text, attachment } = describeContent(message.content, message.message_type);

  const set = (patch: Partial<LabelForm>) => setForm((current) => ({ ...current, ...patch }));
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] }),
    queryClient.invalidateQueries({ queryKey: ['conversations'] }),
  ]);
  const finish = async (visible: boolean, title: string, body: string) => {
    if (visible) { await refresh(); toast({ title, body }); onClose(); return; }
    // The label moved it to a department this account does not see.
    onClose();
    navigate({ pathname: '/conversations', search });
    queryClient.removeQueries({ queryKey: ['conversation', conversationId] });
    await queryClient.invalidateQueries({ queryKey: ['conversations'] });
    toast({ title, body: t('The chat moved to another department and is no longer in your list.') });
  };
  const failure = (cause: unknown) => setServerError(cause instanceof ApiError || cause instanceof Error ? cause.message : String(cause));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.keys(problems).length) return;
    setBusy('save'); setServerError(null);
    try {
      const { data } = await api<{ data: { visible: boolean } }>(`/channels/conversations/${conversationId}/messages/${message.id}/label`, { method: 'POST', body: JSON.stringify(labelPayload(form)) });
      await finish(data.visible, t('Label corrected'), t('This message is {0} now. Nothing was sent or forwarded.', form.category));
    } catch (cause) { failure(cause); } finally { setBusy(null); }
  };

  const undo = async () => {
    setBusy('undo'); setServerError(null);
    try {
      const { data } = await api<{ data: { visible: boolean } }>(`/channels/conversations/${conversationId}/messages/${message.id}/label/undo`, { method: 'POST' });
      await finish(data.visible, t('Correction undone'), manual ? t('The AI label {0} is back on this message.', manual.ai.category) : t('The AI label is back on this message.'));
    } catch (cause) { failure(cause); } finally { setBusy(null); }
  };

  return <Dialog width={520} title={t('Correct label')} busy={Boolean(busy)} onClose={onClose}
    description={t('Changes the label of this message and the conversation\'s category in reports. Nothing is sent, forwarded or re-routed.')}
    footer={<>
      {manual && <Button variant="outline" icon={Undo2} loading={busy === 'undo'} disabled={Boolean(busy)} onClick={() => void undo()} className="mr-auto">
        {busy === 'undo' ? t('Undoing…') : t('Undo correction')}
      </Button>}
      <Button variant="outline" onClick={onClose} disabled={Boolean(busy)}>{t('Cancel')}</Button>
      <Button type="submit" form={FORM_ID} variant="commit" icon={Save} loading={busy === 'save'} disabled={Boolean(busy)}>
        {busy === 'save' ? t('Saving…') : t('Save label')}
      </Button>
    </>}>
    <form id={FORM_ID} onSubmit={(event) => void save(event)} noValidate className="flex flex-col gap-4">
      {serverError && <Alert tone="critical" title={t('Not saved')}>{serverError}</Alert>}
      {options.isError && <Alert tone="warning" title={t('Could not load the product groups')}>{options.error.message}</Alert>}

      <div className="rounded-md border border-hairline px-3 py-2.5">
        <div className="text-label text-muted">{t('Customer message')}</div>
        <p className="m-0 mt-1 line-clamp-3 whitespace-pre-wrap break-words text-body leading-[1.45] text-ink">{text ?? attachment ?? t('No text content')}</p>
      </div>

      {manual && <div className="rounded-md border border-hairline px-3 py-2.5 text-small">
        <div className="text-ink">{labelledBy(manual)} · {formatDateTime(manual.labelled_at)}</div>
        <div className="text-muted">{aiSaid(manual)} · {correctionStatusLabel(manual.status)}</div>
        {manual.note && <div className="mt-1 whitespace-pre-wrap break-words text-muted">{manual.note}</div>}
      </div>}

      <Select label={t('Category')} value={form.category} error={shown('category')} placeholder={t('Choose a category')}
        options={categories.map((code) => ({ value: code, label: `${code} · ${categoryLabel(allCategories, code)}` }))}
        onChange={(event) => set({ category: event.target.value, others_reason: '', product_category: '' })}/>

      {form.category && form.category !== categorization?.category && user && isLimited(user) && !(user.departments ?? []).includes(form.category)
        && <Alert tone="warning" title={t('This chat may leave your list')}>{t('It can move to {0}. Their PIC is not emailed.', form.category)}</Alert>}

      {form.category === 'OTHERS' && <Select label={t('Why OTHERS')} value={form.others_reason} error={shown('others_reason')} placeholder={t('Choose a reason')}
        options={reasons}
        onChange={(event) => set({ others_reason: event.target.value })}/>}

      {form.category === 'SALES' && <Select label={t('Product group')} value={form.product_category}
        hint={options.isPending ? t('Loading product groups…') : groups.length ? t('Optional. Only the active groups of the live policy.') : t('The live policy has no active product groups.')}
        disabled={!groups.length}
        options={[{ value: '', label: t('No product group') }, ...groups.map((group) => ({ value: group.code, label: `${group.code} · ${group.label}` }))]}
        onChange={(event) => set({ product_category: event.target.value })}/>}

      <Textarea label={t('Note')} rows={3} value={form.note} error={shown('note')}
        hint={t('Optional. What the AI missed, for whoever reviews corrections. Up to {0} characters.', noteLimit.toLocaleString())}
        onChange={(event) => set({ note: event.target.value })}/>
    </form>
  </Dialog>;
}
