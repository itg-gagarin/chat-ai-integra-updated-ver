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
import { PaneCaption, ReplyBubble } from './rules-shared';
import type { RulesPolicy } from './use-rules-policy';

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
    return <Alert tone="info" title="Simulate is available to rule editors and super admins">
      This account can view the rules but cannot run a simulation.
    </Alert>;
  }
  if (!draft) {
    return <Alert tone="info" title="Start a draft first">
      A simulation runs against a draft, so you can check changes before they are published. Choose{' '}
      <strong className="font-medium text-ink">Start a draft</strong> in the bar above.
    </Alert>;
  }

  return <div className="flex flex-col gap-4">
    <PaneCaption>
      Enter a sample message to test draft v{draft.version} and see where it would go. No real message is sent.
    </PaneCaption>

    <Card padding={0}>
      <Step number={1} title="Write a sample customer message">
        <Textarea label="Message" rows={3} value={message} data-testid="rules-sim-message"
          onChange={(event) => setMessage(event.target.value)} />
      </Step>

      <Step number={2} title="Choose how to test">
        <Segmented label="How to test" value={mode} onChange={setMode} options={[
          { id: 'ai', label: 'AI classification' },
          { id: 'preview', label: 'Manual preview' },
        ]} />
        <p className="m-0 mt-2 max-w-2xl text-small leading-[1.5] text-muted">
          {mode === 'ai'
            ? 'The AI judges the message with the category definitions in the draft. Results can differ slightly between runs, as they do in real use.'
            : 'The AI does not run. You pick the category, and the system shows what it would do for that category.'}
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label="Category" hint={mode === 'ai' ? 'Chosen by the AI.' : 'Chosen by you.'}>
            <Select value={category} disabled={mode === 'ai'} onChange={(event) => setCategory(event.target.value as Category)}>
              {definitions.map(([code, definition]) => <option key={code} value={code}>{code} · {definition.label}{definition.active ? '' : ' (archived)'}</option>)}
            </Select>
          </Field>
          <Field label="Reply language" hint={mode === 'ai' ? 'Used when the AI cannot be reached.' : undefined}>
            <Select value={language} onChange={(event) => setLanguage(event.target.value as Language)}>
              {LANGUAGES.map((entry) => <option key={entry} value={entry}>{LANGUAGE_LABEL[entry]}</option>)}
            </Select>
          </Field>
          {mode === 'preview' && category === 'SALES' && <>
            <Field label="Product group (optional)">
              <Select value={productCode} onChange={(event) => setProductCode(event.target.value)}>
                <option value="">No product detected</option>
                {groups.map((group) => <option key={group.code} value={group.code}>{group.label}</option>)}
              </Select>
            </Field>
            <Field label="AI confidence">
              <Select value={confidence} disabled={!productCode}
                onChange={(event) => setConfidence(event.target.value as ProductConfidence)}>
                {PRODUCT_CONFIDENCES.map((entry) => <option key={entry} value={entry}>{PRODUCT_CONFIDENCE_LABEL[entry]}</option>)}
              </Select>
            </Field>
          </>}
          {mode === 'preview' && category === 'OTHERS' &&
            <Field label="Others reason" hint="Decides whether the sender gets a reply or the message is only forwarded.">
              <Select value={othersReason} onChange={(event) => setOthersReason(event.target.value as OthersReason)}>
                {OTHERS_REASONS.map((entry) => <option key={entry} value={entry}>{OTHERS_REASON_LABEL[entry]}</option>)}
              </Select>
            </Field>}
          {mode === 'preview' && <div className="flex items-end pb-1">
            <Toggle checked={askingAboutEmployee} onChange={setAskingAboutEmployee}
              label="Asks about a specific employee"
              hint="An outsider asking about a named employee gets only the approved wording, with no PIC number." />
          </div>}
          {mode === 'preview' && <div className="flex items-end pb-1">
            <Toggle checked={reportsMisconduct} onChange={setReportsMisconduct}
              label="Reports misconduct by an employee"
              hint="Goes to Internal audit, or to HR while that category is not active. The AI follows the approved reply, may add one short line of concern, and gives no PIC number." />
          </div>}
        </div>
      </Step>

      <Step number={3} title="Run it and read the result" last>
        <Button variant="secondary" icon={PlayCircle} disabled={run.isPending || !message.trim()} onClick={() => run.mutate()} data-testid="rules-sim-run">
          {run.isPending ? 'Running…' : 'Run simulation'}
        </Button>
      </Step>
    </Card>

    {error && <Alert tone="critical" title="The simulation failed">{error}</Alert>}
    {result && <SimulationReport result={result} staffing={state.staffing} label={policy?.categories.definitions[result.outcome.category]?.label ?? ''} />}
  </div>;
}

function Step({ number, title, children, last }: { number: number; title: string; children: ReactNode; last?: boolean }) {
  return <section className={last ? 'p-4' : 'border-b border-hairline p-4'}>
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
      title={ai ? 'AI classification result' : 'Rule preview, not an AI classification'}>
      {result.mode_reason_en || result.mode_reason_id}
    </Alert>

    {/* Shown above the result, not inside it: for a SALES enquiry none of the rows below happen
        yet, and an editor reading them alone would expect a reply that is three messages away. */}
    {result.intake?.enabled && <Alert tone="info" title="Requirements are collected before forwarding">
      <p className="m-0">{result.intake.note_en || result.intake.note_id}</p>
      {result.intake.first_message && <div className="mt-3"><ReplyBubble>{result.intake.first_message}</ReplyBubble></div>}
    </Alert>}

    <Card title={result.intake?.enabled ? 'Result at handover to the PIC' : 'Result'} icon={ListChecks} padding={0}>
      <dl className="m-0 mt-3 divide-y divide-hairline border-t border-hairline">
        <Row label="Detected category">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={categoryTone(result.outcome.category)}>{result.outcome.category}</StatusPill>
            <span className="text-body text-ink">{label}</span>
            {result.classification && <span className="text-small text-muted">confidence: {result.classification.confidence}</span>}
          </div>
        </Row>

        {product && <Row label="Detected product">
          {product.detected_label
            ? <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone={product.fallback_to_general ? 'amber' : 'emerald'}>{product.detected_label}</StatusPill>
              <span className="text-small text-muted">confidence: {PRODUCT_CONFIDENCE_LABEL[product.confidence]} · minimum: {product.minimum_confidence === 'high' ? 'Sure' : 'Fairly sure'}</span>
            </div>
            : <span className="text-body text-muted">No product group matched</span>}
        </Row>}

        <Row label="Destination team">
          {!result.outcome.forward && <div className="mb-2 text-body text-ink">Not forwarded. The message stays on the dashboard, where it can be forwarded by hand.</div>}
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={staffed ? 'emerald' : 'amber'}><span className="font-mono">{destinationKey}</span></StatusPill>
            {staffed > 0
              ? <span className="text-small text-muted">{staffed === 1 ? '1 active PIC, no backup' : `${staffed} active PICs, the first one receives it`}</span>
              : <span className="flex items-center gap-1.5 text-small text-ink"><AlertTriangle size={14} aria-hidden="true" className="text-status-amber" /> No active PIC yet</span>}
          </div>
          {product?.fallback_to_general && <div className="mt-2 flex items-start gap-2 text-small text-ink">
            <CornerDownRight size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-status-amber" />
            <span>Sent to General sales instead. {product.fallback_explanation_id}</span>
          </div>}
          {misconduct && !staffed && <div className="mt-2 flex items-start gap-2 text-small text-ink">
            <CornerDownRight size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-status-amber" />
            <span>{audit ? 'Sent to nobody, and an alert is raised, until a PIC is added to Internal audit in Settings.'
              : 'Sent to the HR team instead until a PIC is added to the misconduct team in Settings.'}</span>
          </div>}
        </Row>

        <Row label="Reply to the customer">
          {result.outcome.preview_text
            ? <ReplyBubble>{result.outcome.preview_text}</ReplyBubble>
            : <span className="text-body text-muted">No auto-reply: {result.outcome.auto_reply_reason}</span>}
          {!misconduct && result.outcome.reply_mode === 'exact' && result.outcome.preview_text && <p className="m-0 mt-2 text-small leading-[1.5] text-muted">
            Sent as written. The AI does not reword it.
          </p>}
          {misconduct && result.outcome.preview_text && <p className="m-0 mt-2 text-small leading-[1.5] text-muted">
            The AI follows this approved text and may add one short line of concern. This text is sent as written when its reply does not pass the checks.
          </p>}
        </Row>
      </dl>
    </Card>

    <Collapsible id="rules-sim-details" title="Explanation and sources used"
      summary="The summary for the PIC, why the AI chose the product, and the catalogue excerpts it relied on.">
      <div className="flex flex-col gap-4">
        {result.classification && <div>
          <div className="text-label text-muted">Summary for the PIC</div>
          <p className="m-0 mt-1 text-body leading-[1.5] text-ink">{result.classification.summary}</p>
        </div>}
        {(result.classification?.labelled_examples?.length ?? 0) > 0 && <div>
          <div className="text-label text-muted">Labelled examples</div>
          <p className="m-0 mt-1 text-body text-ink">
            <LabelledExamplesUsed examples={result.classification!.labelled_examples!} linked={canLabelMessages(user?.role)}/>
          </p>
        </div>}
        {product?.reason && <div>
          <div className="text-label text-muted">Why the AI chose this product group</div>
          <p className="m-0 mt-1 text-body leading-[1.5] text-ink">{product.reason}</p>
        </div>}
        {product && <div>
          <div className="flex flex-wrap items-center gap-2">
            <BookOpenCheck size={15} aria-hidden="true" className="text-muted" />
            <span className="text-label text-muted">Catalogue sources</span>
            <code className="rounded-xs bg-subtle px-1.5 py-0.5 font-mono text-[11px] text-muted">
              {Object.entries(product.evidence_filter).map(([key, value]) => `${key}=${value}`).join(' · ')}
            </code>
          </div>
          {product.evidence.length ? <div className="mt-2 flex flex-col gap-2">
            {product.evidence.map((item, index) => <div key={index} className="rounded-md border border-hairline p-3">
              <div className="flex items-center justify-between gap-2 text-small text-muted">
                <span>{item.source ?? 'Catalogue document'}</span><span className="tabular-nums">Similarity {Math.round(item.score * 100)}%</span>
              </div>
              <div className="mt-1.5 whitespace-pre-wrap text-small leading-[1.5] text-ink">{item.excerpt}</div>
            </div>)}
            <p className="m-0 text-small text-muted">
              The AI uses these excerpts as a reference to recognise the product. Catalogue contents cannot add a product
              group or choose the destination team.
            </p>
          </div> : <p className="m-0 mt-2 text-small text-muted">
            No catalogue excerpt was used. In a manual preview the AI does not run. In an AI classification it means the
            Knowledge base has no document labelled as the Sales product catalogue yet.
          </p>}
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
