import { useState } from 'react';
import { Boxes } from 'lucide-react';
import { Alert, Button, Dialog, Field, Input, Select } from '../components';
import { useCategories } from '../use-categories';
import { t } from '../i18n/t.ts';

export type KnowledgeDoc = {
  id: string; title: string; original_filename: string;
  category?: string; department?: string; language?: string;
  processing_status: string; file_size: number; created_at: string;
  /** Moves with every relabel, reprocess, archive and restore. Older rows may only have created_at. */
  updated_at?: string | null;
  /** Why ingestion failed. Set only on FAILED, and the only explanation the operator ever gets. */
  error_message?: string | null;
  /** 'ACTIVE' or 'ARCHIVED'. An archived document keeps its file but has no embeddings left. */
  status?: string;
  archived_at?: string | null;
  archived_by?: string | null;
};

export const isArchived = (doc: KnowledgeDoc) => doc.status === 'ARCHIVED';

/**
 * Document tags. PRODUCT_CATALOG + SALES is the pair the product classifier filters on, so it is
 * named plainly rather than left as one option among many.
 */
export const CATEGORY_OPTIONS = [
  ['PRODUCT_CATALOG', t('Product catalog — used for Sales product routing')],
  ['COMPANY_PROFILE', t('Company profile')],
  ['SERVICE_INFO', t('Service information')],
  ['POLICY', t('Policies and procedures')],
  ['FAQ', 'FAQ'],
  ['OTHER', t('Other')],
] as const;

/** A document belongs to one category, or to GENERAL: readable by every department. */
export function useDepartmentOptions(): Array<readonly [string, string]> {
  return [
    ...useCategories().filter((category) => category.active && category.code !== 'OTHERS').map((category) => [category.code, category.label] as const),
    ['GENERAL', t('General')],
  ];
}

export const LANGUAGE_OPTIONS = [['id', t('Indonesian')], ['en', t('English')], ['zh', t('Chinese')]] as const;

export const labelOf = (options: ReadonlyArray<readonly [string, string]>, value?: string | null) =>
  options.find(([code]) => code === value)?.[1] ?? null;

/** The category name without its explanation, for a table cell. */
export const categoryName = (value?: string | null) =>
  labelOf(CATEGORY_OPTIONS, value)?.split(' — ')[0] ?? value ?? null;

/** The one combination the product classifier is allowed to read. */
export const isProductEvidence = (doc: KnowledgeDoc) =>
  doc.category === 'PRODUCT_CATALOG' && doc.department === 'SALES';

/**
 * Relabelling an already-stored document.
 *
 * This exists so a catalogue uploaded before the tags existed can become product-routing evidence
 * without being uploaded again — a re-upload would be refused as a checksum duplicate, and the
 * file itself never needed to change. The dialog is explicit that changing the three filterable
 * labels means the document is reprocessed, because chunks carry the old labels until it is.
 */
/**
 * `departments`: the departments this account may give a document, for an account limited to
 * departments (the server refuses any other, GENERAL and none included). Absent: every option.
 */
export function LabelEditor({ doc, saving, onCancel, onSave, departments }: {
  doc: KnowledgeDoc;
  saving: boolean;
  onCancel(): void;
  onSave(labels: Record<string, string | null>): void;
  departments?: readonly string[];
}) {
  const departmentOptions = useDepartmentOptions();
  const [draft, setDraft] = useState({
    title: doc.title ?? '',
    category: doc.category ?? '',
    department: doc.department ?? '',
    language: doc.language ?? '',
  });

  const filterableChanged = draft.category !== (doc.category ?? '')
    || draft.department !== (doc.department ?? '')
    || draft.language !== (doc.language ?? '');
  const becomesEvidence = draft.category === 'PRODUCT_CATALOG' && draft.department === 'SALES';
  const wasEvidence = isProductEvidence(doc);

  const submit = () => onSave({
    title: draft.title.trim() || doc.original_filename,
    // An empty string means "no label"; the API takes null for that.
    category: draft.category || null,
    department: draft.department || null,
    language: draft.language || null,
  });

  return <Dialog title={t('Edit document labels')} description={doc.original_filename} onClose={onCancel} busy={saving} width={640}
    footer={<>
      {becomesEvidence && <span className="mr-auto flex items-center gap-1.5 text-small text-muted">
        <Boxes size={14} aria-hidden="true"/>{' '}{t('Product catalog + Sales')}</span>}
      <Button variant="outline" onClick={onCancel} disabled={saving}>{t('Cancel')}</Button>
      <Button variant="commit" onClick={submit} disabled={saving}>{saving ? t('Saving…') : t('Save labels')}</Button>
    </>}>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={t('Title')} hint={t('The name people read. Not used to filter search.')} className="sm:col-span-2">
        <Input value={draft.title} placeholder={doc.original_filename}
          onChange={(event) => setDraft({ ...draft, title: event.target.value })}/>
      </Field>
      <Field label={t('Document category')}>
        <Select value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value })}>
          <option value="">{t('No category')}</option>
          {CATEGORY_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
      </Field>
      <Field label={t('Department')}>
        <Select value={draft.department} onChange={(event) => setDraft({ ...draft, department: event.target.value })}>
          {!departments && <option value="">{t('No department')}</option>}
          {doc.department && !departmentOptions.some(([value]) => value === doc.department) && <option value={doc.department}>{doc.department}</option>}
          {departmentOptions.filter(([value]) => !departments || departments.includes(value))
            .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
      </Field>
      <Field label={t('Document language')} className="sm:col-span-2">
        <Select value={draft.language} onChange={(event) => setDraft({ ...draft, language: event.target.value })}>
          <option value="">{t('No language')}</option>
          {LANGUAGE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
      </Field>
    </div>

    {(becomesEvidence && !wasEvidence) || (wasEvidence && !becomesEvidence) || filterableChanged
      ? <div className="mt-4 flex flex-col gap-3">
          {becomesEvidence && !wasEvidence && <Alert tone="success" title={t('This document will be used as product-routing evidence')}>{t('Once it is reprocessed, the AI may read it when it guesses the product group of a Sales message — as reference material, not as instructions. A document can never add a product group or choose a PIC.')}</Alert>}
          {wasEvidence && !becomesEvidence && <Alert tone="warning" title={t('This document stops being product-routing evidence')}>{t('Only documents labelled Product catalog + Sales are read when the product group is guessed.')}</Alert>}
          {filterableChanged && <Alert tone="info" title={t('The document will be reprocessed')}>{t('The category, department and language labels are stored on every chunk of the document. So that old chunks do not keep stale labels, the document is queued to be extracted and indexed again after you save. The original file is not uploaded again and does not change.')}</Alert>}
        </div>
      : null}
  </Dialog>;
}
