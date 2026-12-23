import { useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, BookOpenCheck, CornerDownRight, ListChecks, PlayCircle } from 'lucide-react';
import { Alert, Button, Card, Collapsible, Field, Segmented, Select, StatusPill, Textarea, Toggle, categoryTone } from '../../components';
import { useAuth } from '../../auth';
import { api } from '../../lib';
import { canLabelMessages } from '../inbox/manual-label';
import { LabelledExamplesUsed } from '../inbox/parts';
import {
  LANGUAGES, LANGUAGE_LABEL,
  PRODUCT_CONFIDENCES, PRODUCT_CONFIDENCE_LABEL,
  OTHERS_REASONS, OTHERS_REASON_LABEL,
  type Category, type Language, type OthersReason, type ProductConfidence, type SimulationResult,
} from '../rules-policy.types';
import { ReplyBubble } from './rules-shared';
import type { RulesPolicy } from './use-rules-policy';
import { t } from '../../i18n/t.ts';

const asMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * Simulate: one message in, one explained outcome out.
 *
 * Laid out as three numbered steps because the mode choice changes what the result even means.
 * Results are ordered the way someone reads them: what was it, which product, who gets it, what
 * does the customer see. Evidence and confidence stay available, one disclosure down. Nothing is
 * sent to anyone: the server only reports what would happen.
 */
export function RulesSimulator({ policy: state }: { policy: RulesPolicy }) {
  const { capabilities, draft, policy } = state;
  // A sample customer message, in the language customers actually write in.
  const [message, setMessage] = useState('Selamat siang, saya butuh 50 pintu kamar hotel lengkap dengan kusen. Bisa dibantu?');
  const [mode, setMode] = useState<'ai' | 'preview'>('ai');
  const [category, setCategory] = useState<Category>('SALES');
  const [language, setLanguage] = useState<Language>('id');
  const [productCode, setProductCode] = useState('');
  const [confidence, setConfidence] = useState<ProductConfidence>('high');
  // OTHERS is six different situations wearing one name, and which one decides whether the
  // sender hears anything at all — so the preview has to let the editor pick.
  const [othersReason, setOthersReason] = useState<OthersReason>('out_of_scope');
  const [askingAboutEmployee, setAskingAboutEmployee] = useState(false);
  const [reportsMisconduct, setReportsMisconduct] = useState(false);
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [error, setError] = useState('');

  // A message can still arrive in a conversation filed under an archived category, so all are offered.
  const definitions = Object.entries(policy?.categories.definitions ?? {});

  const groups = policy?.product_routing.groups.filter((group) => group.active) ?? [];

  const run = useMutation({
    mutationFn: () => api<{ data: SimulationResult }>(`/rules/policy/versions/${draft!.version}/simulate`, {
      method: 'POST',
      body: JSON.stringify({
        message, language,
        ...(mode === 'preview' ? { category } : {}),
        ...(mode === 'preview' && category === 'SALES' && productCode
          ? { product_category: productCode, product_confidence: confidence } : {}),
        ...(mode === 'preview' && category === 'OTHERS' ? { others_reason: othersReason } : {}),
        ...(mode === 'preview' && (askingAboutEmployee || reportsMisconduct) ? {
          flags: [...(askingAboutEmployee ? ['employee_inquiry'] : []), ...(reportsMisconduct ? ['misconduct_report'] : [])],
        } : {}),
      }),
    }),
    onSuccess: (response) => { setResult(response.data); setError(''); },
    onError: (cause) => { setResult(null); setError(asMessage(cause)); },
  });

  if (!capabilities.simulate) {
    return <Alert tone="info" title={t('Only a super admin or rule editor can simulate')} />;
  }
  if (!draft) {
    return <Alert tone="info" title={t('Start a draft first')}>{t('A simulation runs on a draft.')}</Alert>;
  }

  return <div className="flex flex-col gap-4">
    <Card padding={0}>
      <Step number={1} title={t('Write a message')}>
        <Textarea label={t('Message')} rows={3} value={message} data-testid="rules-sim-message"
          onChange={(event) => setMessage(event.target.value)} />
      </Step>

      <Step number={2} title={t('Choose who sorts it')}>
        <Segmented label={t('How to test')} value={mode} onChange={setMode} options={[
          { id: 'ai', label: t('The AI') },
          { id: 'preview', label: t('I pick the category') },
        ]} />
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label={t('Category')} hint={mode === 'ai' ? t('Chosen by the AI') : undefined}>
            <Select value={category} disabled={mode === 'ai'} onChange={(event) => setCategory(event.target.value as Category)}>
              {definitions.map(([code, definition]) => <option key={code} value={code}>{code} · {definition.label}{definition.active ? '' : t(' (archived)')}</option>)}
            </Select>
          </Field>
          <Field label={t('Reply language')} >
            <Select value={language} onChange={(event) => setLanguage(event.target.value as Language)}>
              {LANGUAGES.map((entry) => <option key={entry} value={entry}>{LANGUAGE_LABEL[entry]}</option>)}
            </Select>
          </Field>
          {mode === 'preview' && category === 'SALES' && <>
            <Field label={t('Product group (optional)')}>
              <Select value={productCode} onChange={(event) => setProductCode(event.target.value)}>
                <option value="">{t('No product detected')}</option>
                {groups.map((group) => <option key={group.code} value={group.code}>{group.label}</option>)}
              </Select>
            </Field>
            <Field label={t('AI confidence')}>
              <Select value={confidence} disabled={!productCode}
                onChange={(event) => setConfidence(event.target.value as ProductConfidence)}>
                {PRODUCT_CONFIDENCES.map((entry) => <option key={entry} value={entry}>{PRODUCT_CONFIDENCE_LABEL[entry]}</option>)}
              </Select>
            </Field>
          </>}
          {mode === 'preview' && category === 'OTHERS' &&
            <Field label={t('Others reason')}>
              <Select value={othersReason} onChange={(event) => setOthersReason(event.target.value as OthersReason)}>
                {OTHERS_REASONS.map((entry) => <option key={entry} value={entry}>{OTHERS_REASON_LABEL[entry]}</option>)}
              </Select>
            </Field>}
          {mode === 'preview' && <div className="flex items-end pb-1">
            <Toggle checked={askingAboutEmployee} onChange={setAskingAboutEmployee}
              label={t('Asks about a specific employee')} />
          </div>}
          {mode === 'preview' && <div className="flex items-end pb-1">
            <Toggle checked={reportsMisconduct} onChange={setReportsMisconduct}
              label={t('Reports misconduct by an employee')} />
          </div>}
        </div>
      </Step>

      <Step number={3} title={t('Run it, nothing is sent')} last>
        <Button variant="secondary" icon={PlayCircle} disabled={run.isPending || !message.trim()} onClick={() => run.mutate()} data-testid="rules-sim-run">
          {run.isPending ? t('Running…') : t('Run simulation')}
        </Button>
      </Step>
    </Card>

    {error && <Alert tone="critical" title={t('The simulation failed')}>{error}</Alert>}
    {result && <SimulationReport result={result} staffing={state.staffing} label={policy?.categories.definitions[result.outcome.category]?.label ?? ''} />}
  </div>;
}

function Step({ number, title, children, last }: { number: number; title: string; children: ReactNode; last?: boolean }) {
  return <section className={last ? 'p-5' : 'border-b border-hairline p-5'}>
    <h3 className="m-0 flex items-center gap-2.5 text-h4 text-ink">
      <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-full bg-subtle text-[11px] font-semibold tabular-nums text-muted">{number}</span>
      {title}
    </h3>
    <div className="mt-3">{children}</div>
  </section>;
}

function SimulationReport({ result, staffing, label }: { result: SimulationResult; staffing: Record<string, number>; label: string }) {
  const { user } = useAuth();
  const ai = result.mode === 'llm_classification';
  const product = result.product;
  const misconduct = Boolean(result.outcome.routing_key);
  // Internal audit's own PICs receive its reports; before that category exists, HR has a team for them.
  const audit = misconduct && result.outcome.category === 'INTERNAL_AUDIT';
  const destinationKey = product?.routing_key ?? (audit ? result.outcome.category : result.outcome.routing_key) ?? result.outcome.pic_category;
  const staffed = staffing[destinationKey] ?? 0;

  return <div className="flex flex-col gap-4" data-testid="rules-sim-result">
    <Alert tone={ai ? 'success' : 'warning'}
      title={ai ? t('AI classification result') : t('Rule preview, not an AI classification')}>
      {result.mode_reason_en || result.mode_reason_id}
    </Alert>

    {/* Shown above the result, not inside it: for a SALES enquiry none of the rows below happen
        yet, and an editor reading them alone would expect a reply that is three messages away. */}
    {result.intake?.enabled && <Alert tone="info" title={t('Requirements are collected before forwarding')}>
      <p className="m-0">{result.intake.note_en || result.intake.note_id}</p>
      {result.intake.first_message && <div className="mt-3"><ReplyBubble>{result.intake.first_message}</ReplyBubble></div>}
    </Alert>}

    <Card title={result.intake?.enabled ? t('Result at handover to the PIC') : t('Result')} icon={ListChecks} padding={0}>
      <dl className="m-0 mt-3 divide-y divide-hairline border-t border-hairline">
        <Row label={t('Detected category')}>
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={categoryTone(result.outcome.category)}>{result.outcome.category}</StatusPill>
            <span className="text-body text-ink">{label}</span>
            {result.classification && <span className="text-small text-muted">{t('confidence:')}{' '}{t(result.classification.confidence)}</span>}
          </div>
        </Row>

        {product && <Row label={t('Detected product')}>
          {product.detected_label
            ? <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone={product.fallback_to_general ? 'amber' : 'emerald'}>{product.detected_label}</StatusPill>
              <span className="text-small text-muted">{t('confidence:')}{' '}{PRODUCT_CONFIDENCE_LABEL[product.confidence]}{' · '}{t('minimum:')}{' '}{product.minimum_confidence === 'high' ? t('Sure') : t('Fairly sure')}</span>
            </div>
            : <span className="text-body text-muted">{t('No product group matched')}</span>}
        </Row>}

        <Row label={t('Destination team')}>
          {!result.outcome.forward && <div className="mb-2 text-body text-ink">{t('Not forwarded. The message stays on the dashboard, where it can be forwarded by hand.')}</div>}
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={staffed ? 'emerald' : 'amber'}><span className="font-mono">{destinationKey}</span></StatusPill>
            {staffed > 0
              ? <span className="text-small text-muted">{staffed === 1 ? t('1 active PIC, no backup') : t('{0} active PICs, the first one receives it', staffed)}</span>
              : <span className="flex items-center gap-1.5 text-small text-ink"><AlertTriangle size={14} aria-hidden="true" className="text-status-amber" />{' '}{t('No active PIC yet')}</span>}
          </div>
          {product?.fallback_to_general && <div className="mt-2 flex items-start gap-2 text-small text-ink">
            <CornerDownRight size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-status-amber" />
            <span>{t('Sent to General sales instead.')}{' '}{product.fallback_explanation_id}</span>
          </div>}
          {misconduct && !staffed && <div className="mt-2 flex items-start gap-2 text-small text-ink">
            <CornerDownRight size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-status-amber" />
            <span>{audit ? t('Sent to nobody, and an alert is raised, until a PIC is added to Internal audit in Settings.')
              : t('Sent to the HR team instead until a PIC is added to the misconduct team in Settings.')}</span>
          </div>}
        </Row>

        <Row label={t('Reply to the customer')}>
          {result.outcome.preview_text
            ? <ReplyBubble>{result.outcome.preview_text}</ReplyBubble>
            : <span className="text-body text-muted">{t('No auto-reply:')}{' '}{result.outcome.auto_reply_reason}</span>}
          {!misconduct && result.outcome.reply_mode === 'exact' && result.outcome.preview_text && <p className="m-0 mt-2 text-small leading-[1.5] text-muted">{t('Sent as written. The AI does not reword it.')}</p>}
          {misconduct && result.outcome.preview_text && <p className="m-0 mt-2 text-small leading-[1.5] text-muted">{t('The AI follows this approved text and may add one short line of concern. This text is sent as written when its reply does not pass the checks.')}</p>}
        </Row>
      </dl>
    </Card>

    <Collapsible id="rules-sim-details" title={t('Explanation and sources used')}
>
      <div className="flex flex-col gap-4">
        {result.classification && <div>
          <div className="text-label text-muted">{t('Summary for the PIC')}</div>
          <p className="m-0 mt-1 text-body leading-[1.5] text-ink">{result.classification.summary}</p>
        </div>}
        {(result.classification?.labelled_examples?.length ?? 0) > 0 && <div>
          <div className="text-label text-muted">{t('Labelled examples')}</div>
          <p className="m-0 mt-1 text-body text-ink">
            <LabelledExamplesUsed examples={result.classification!.labelled_examples!} linked={canLabelMessages(user?.role)}/>
          </p>
        </div>}
        {product?.reason && <div>
          <div className="text-label text-muted">{t('Why the AI chose this product group')}</div>
          <p className="m-0 mt-1 text-body leading-[1.5] text-ink">{product.reason}</p>
        </div>}
        {product && <div>
          <div className="flex flex-wrap items-center gap-2">
            <BookOpenCheck size={15} aria-hidden="true" className="text-muted" />
            <span className="text-label text-muted">{t('Catalogue sources')}</span>
            <code className="rounded-xs bg-subtle px-1.5 py-0.5 font-mono text-[11px] text-muted">
              {Object.entries(product.evidence_filter).map(([key, value]) => `${key}=${value}`).join(' · ')}
            </code>
          </div>
          {product.evidence.length ? <div className="mt-2 flex flex-col gap-2">
            {product.evidence.map((item, index) => <div key={index} className="rounded-md border border-hairline p-3">
              <div className="flex items-center justify-between gap-2 text-small text-muted">
                <span>{item.source ?? t('Catalogue document')}</span><span className="tabular-nums">{t('Similarity')}{' '}{Math.round(item.score * 100)}%</span>
              </div>
              <div className="mt-1.5 whitespace-pre-wrap text-small leading-[1.5] text-ink">{item.excerpt}</div>
            </div>)}
          </div> : <p className="m-0 mt-2 text-small text-muted">{t('No catalogue excerpt was used.')}</p>}
        </div>}
        {result.outcome.warnings.map((warning, index) => <div key={index} className="flex items-start gap-2 text-small text-ink">
          <AlertTriangle size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-status-amber" />{warning}
        </div>)}
      </div>
    </Collapsible>
  </div>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="grid gap-1 px-4 py-3 sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-4">
    <dt className="text-label text-muted sm:pt-0.5">{label}</dt>
    <dd className="m-0 min-w-0">{children}</dd>
  </div>;
}
