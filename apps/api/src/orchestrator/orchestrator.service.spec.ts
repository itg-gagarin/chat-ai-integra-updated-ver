import { AUDIT_CHECKLIST } from '../rules/report-setup';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MESSAGE_CATEGORIES, type CategoryClassification, type MessageCategory } from '@integra/shared';
import { PromptService } from '../prompt/prompt.service';
import { RuleFileLoaderService } from '../rules/rule-file-loader.service';
import { RuleSourceAdapterService } from '../rules/rule-source-adapter.service';
import { CategoryRouterService } from './category-router.service';
import { OrchestratorService } from './orchestrator.service';
import { OutputValidatorService } from './output-validator.service';
import { SalesIntakeService } from '../intake/sales-intake.service';
import { ProductRouterService } from '../rules/product-router.service';

// Synthetic placeholder; no real PIC number ever enters the repository.
const PIC_NUMBER = '628000000001';
const CAREER_LINK = 'https://career.integragroup-indonesia.com/career';
const JOB_REPLY = `Terima kasih, pesan Anda kami teruskan ke tim Rekrutmen. Lowongan terbaru dapat dilihat di ${CAREER_LINK}`;

const classification = (patch: Partial<CategoryClassification> = {}): CategoryClassification => ({
  category: 'SALES', language: 'id', confidence: 'high', has_cv: false,
  needs_manual_review: false, summary: 'Customer asks about desks.',
  others_reason: null, flags: [], is_complaint: false,
  product_category: null, product_confidence: 'unknown', product_reason: '', ...patch,
});

/** A PIC staffing one desk. The desk is a routing key now, which for these tests is the category. */
const picFor = (routingKey: string) => ({
  id: `pic-${routingKey.toLowerCase()}`, category: routingKey.split('_')[0] as MessageCategory,
  routing_key: routingKey, name: `${routingKey} PIC`,
  wa_number: PIC_NUMBER, priority: 10, active: true, source: 'database' as const,
});

describe('OrchestratorService (single shot)', () => {
  let policies: Map<string, unknown>;

  beforeAll(async () => {
    const files = await new RuleFileLoaderService().load(resolve(__dirname, '../../../../rule'));
    const adapter = new RuleSourceAdapterService();
    policies = new Map(files.map((file) => adapter.adapt(file)).map((source) => [source.metadata.kind, source.rawDocument]));
  });

  const rules = () => ({ getPolicy: vi.fn((kind: string) => structuredClone(policies.get(kind))) });

  // The tests of what is asked and when read the text as written; the model's own are marked.
  beforeAll(() => { process.env.SALES_INTAKE_REPLY_MODE = 'template'; });
  afterAll(() => { delete process.env.SALES_INTAKE_REPLY_MODE; });

  function harness(options: {
    classification?: CategoryClassification;
    llmAnswer?: string;
    llmFails?: boolean;
    picMissing?: boolean;
    knowledge?: Array<{ document: { pageContent: string } }>;
    /** What the intake extractor reads out of this message. */
    extraction?: Record<string, unknown>;
    /** The conversation as it stood before the message. Null is a first contact. */
    session?: Record<string, unknown> | null;
    /** false builds the orchestrator without intake, which is the pre-intake behaviour. */
    intake?: false;
    /** What the product pass makes of the answers an intake collected, at handover. */
    handoverProduct?: Record<string, unknown>;
    /** The conversation's earlier turns and replies, as the session service reads them. */
    earlier?: { turns: Array<Record<string, unknown>>; replies: string[] };
    /** Every PIC's name, for the check on a generated clarifying question. */
    picNames?: string[];
    /** Internal Audit made in the dashboard: published, live. */
    audit?: boolean;
  } = {}) {
    const result = options.classification ?? classification();
    const classifier = {
      classifyMessage: vi.fn().mockResolvedValue(result),
      // The handover re-routes on the collected answers, not on the last thing typed.
      classifyProduct: vi.fn().mockResolvedValue(options.handoverProduct ?? { product_category: null, product_confidence: 'unknown', product_reason: '' }),
    };
    const resolveOne = vi.fn(async (routingKey: string) => (options.picMissing ? null : picFor(routingKey)));
    const picRegistry = {
      resolveByKey: resolveOne,
      isConfidential: vi.fn(async () => false),
      resolveChainByKey: vi.fn(async (routingKey: string) => (options.picMissing ? [] : [picFor(routingKey)])),
      resolve: resolveOne,
      // The PIC a closed conversation already gave the customer, looked up again for a follow-up.
      findById: vi.fn(async (id: string) => (options.picMissing ? null : { ...picFor('SALES'), id, name: 'Budi Sales' })),
      list: vi.fn(async () => (options.picNames ?? []).map((name) => ({ ...picFor('OTHERS'), name, usable: true }))),
    };
    const ruleRegistry = rules();
    if (options.audit) ruleRegistry.getPolicy.mockImplementation((kind: string) => {
      const document = structuredClone(policies.get(kind)) as { categories: { output: { category: string[] }; definitions: Record<string, unknown> } };
      if (kind !== 'CATEGORY_POLICY') return document;
      document.categories.output.category.push('INTERNAL_AUDIT');
      document.categories.definitions.INTERNAL_AUDIT = { label: 'Internal audit', active: true };
      return document;
    });
    // With the product router attached, a handover can actually reach a product desk, which is
    // what the re-routing on collected answers exists to do.
    const router = new CategoryRouterService(picRegistry as never, ruleRegistry as never, new ProductRouterService(ruleRegistry as never));
    const llm = {
      chat: options.llmFails
        ? vi.fn().mockRejectedValue(new Error('Anthropic 503: overloaded'))
        : vi.fn().mockResolvedValue({
            content: options.llmAnswer ?? 'Terima kasih, pesan Anda kami teruskan ke tim terkait dan mereka akan menghubungi Anda langsung.',
            model: 'claude-sonnet-5',
            usage: { input_tokens: 900, output_tokens: 40, cache_read_input_tokens: 850 },
          }),
    };
    const retrieval = { retrieve: vi.fn().mockResolvedValue(options.knowledge ?? []) };
    // The intake extractor goes through the same structured-output helper the classifier uses.
    const llmWithExtraction = {
      ...llm,
      structuredChat: vi.fn(async (_messages: unknown, parse: (value: unknown) => unknown) => ({
        content: parse(options.extraction ?? { scope: 'short', fields: {}, buyer_cannot_answer: false }),
      })),
    };
    const intake = new SalesIntakeService(llmWithExtraction as never, ruleRegistry as never);
    const sessions = {
      load: vi.fn().mockResolvedValue(options.session ?? null),
      earlierTurns: vi.fn().mockResolvedValue(options.earlier ?? { turns: [], replies: [] }),
    };
    const service = new OrchestratorService(
      classifier as never, router, llmWithExtraction as never,
      new PromptService(ruleRegistry as never), new OutputValidatorService(), retrieval as never,
      options.intake === false ? undefined : intake, sessions as never,
    );
    return { service, classifier, llm: llmWithExtraction, picRegistry, retrieval, intake, sessions };
  }

  describe('pipeline order', () => {
    it('retrieves knowledge first and hands it to the classifier as context', async () => {
      const { service, classifier, retrieval } = harness({ knowledge: [{ document: { pageContent: 'Integra memproduksi furniture kayu jati.' } }] });
      const result = await service.process({ message: 'Ada meja kantor?' });
      expect(retrieval.retrieve).toHaveBeenCalledWith('Ada meja kantor?', { topK: 4 });
      expect(classifier.classifyMessage).toHaveBeenCalledWith(expect.objectContaining({
        message: 'Ada meja kantor?', knowledge_context: 'Integra memproduksi furniture kayu jati.',
      }));
      expect(result.debug.knowledge_hits).toBe(1);
    });

    it('hands earlier conversation turns to the classifier', async () => {
      const { service, classifier } = harness();
      const history = ['Customer: Hi', 'Customer: I would like to order bed for us.'];
      await service.process({ message: 'Would you please guide us.', history });
      expect(classifier.classifyMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'Would you please guide us.', history }));
    });

    it('classifies without knowledge when retrieval fails, and still produces a plan', async () => {
      const { service } = harness();
      const retrievalFails = harness({ classification: classification({ category: 'SUPPLIER' }) });
      retrievalFails.retrieval.retrieve.mockRejectedValue(new Error('vector store unavailable'));
      const result = await retrievalFails.service.process({ message: 'Ada meja kantor?' });
      expect(result.plan.forward.send).toBe(true);
      expect(result.debug.knowledge_hits).toBe(0);
      expect((await service.process({ message: 'x' })).classification.category).toBe('SALES');
    });

    it('never sends anything itself; it only returns a delivery plan', async () => {
      const { service } = harness();
      const result = await service.process({ message: 'Ada meja kantor?' });
      // The separate contact leg is gone: the PIC's details ride inside the auto-reply.
      expect(Object.keys(result.plan).sort()).toEqual(['auto_reply', 'forward']);
    });
  });

  describe('the six category branches', () => {
    // SALES is absent on purpose: it now opens an intake instead, which has its own tests below.
    it.each(['HR', 'SUPPLIER', 'EXIM'] as const)('%s: replies once, with the PIC contact inside, and forwards', async (category) => {
      const { service } = harness({ classification: classification({ category }) });
      const result = await service.process({ message: 'pesan uji' });
      expect(result.plan.auto_reply.send).toBe(true);
      expect(result.plan.auto_reply.includes_pic_contact).toBe(true);
      expect(result.plan.auto_reply.text).toContain(`${category} PIC`);
      expect(result.plan.auto_reply.text).toContain(PIC_NUMBER);
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: `pic-${category.toLowerCase()}` });
      expect(result.route.special_action).toBeNull();
    });

    it('JOB with a CV: replies and forwards to recruitment', async () => {
      const { service } = harness({ classification: classification({ category: 'JOB', has_cv: true }), llmAnswer: JOB_REPLY });
      const result = await service.process({ message: 'Lamaran saya terlampir.' });
      expect(result.plan.auto_reply.send).toBe(true);
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-job' });
    });

    it('JOB WITHOUT a CV still forwards — FR-05 was withdrawn', async () => {
      const { service } = harness({ classification: classification({ category: 'JOB', has_cv: false }), llmAnswer: JOB_REPLY });
      const result = await service.process({ message: 'Masih ada lowongan?' });
      expect(result.plan.auto_reply.send).toBe(true);
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-job' });
      expect(result.plan.forward.reason).toBeUndefined();
    });

    it.each([true, false])('JOB reply carries the career link when has_cv=%s', async (hasCv) => {
      const { service } = harness({ classification: classification({ category: 'JOB', has_cv: hasCv }), llmAnswer: JOB_REPLY });
      const result = await service.process({ message: 'lamaran' });
      expect(result.plan.auto_reply.text).toContain(CAREER_LINK);
    });

    it('falls back to the template when the model drops the career link', async () => {
      const { service } = harness({
        classification: classification({ category: 'JOB' }),
        llmAnswer: 'Terima kasih, lamaran Anda kami teruskan ke tim Rekrutmen kami.',
      });
      const result = await service.process({ message: 'lamaran' });
      expect(result.validation.errors).toContain('missing_required_link');
      expect(result.plan.auto_reply).toMatchObject({ send: true, reason: 'template_fallback' });
      expect(result.plan.auto_reply.text).toContain(CAREER_LINK);
    });

    it('OTHERS: no auto-reply and no contact line, and a bare acknowledgement stays on the dashboard', async () => {
      const { service, llm } = harness({
        classification: classification({ category: 'OTHERS', others_reason: 'greeting', confidence: 'low', needs_manual_review: true }),
      });
      // An acknowledgement, not a salutation: since 2026-10-14 a bare "Halo" is greeted back.
      const result = await service.process({ message: 'Oke, terima kasih' });
      expect(result.plan.auto_reply).toMatchObject({
        send: false, text: null, includes_pic_contact: false, reason: 'others_reason_is_silent',
      });
      expect(llm.chat).not.toHaveBeenCalled();
      // Kept from the General PIC since 2026-10-20, and said so rather than left looking skipped.
      expect(result.plan.forward).toMatchObject({ send: false, reason: 'others_reason_not_forwarded' });
    });

    it('declines an out-of-scope request with the stock text, and still forwards it', async () => {
      const { service, llm } = harness({
        classification: classification({ category: 'OTHERS', others_reason: 'out_of_scope', confidence: 'high' }),
      });
      const result = await service.process({ message: 'Ada kasur spring bed 200 unit?' });
      expect(result.plan.auto_reply).toMatchObject({ send: true, includes_pic_contact: false, reason: 'others_out_of_scope' });
      expect(result.plan.auto_reply.text).toContain('tidak menyediakan barang tersebut');
      // Sent as written, so no model is involved and nothing can drift into a maybe.
      expect(llm.chat).not.toHaveBeenCalled();
      expect(result.plan.forward.send).toBe(true);
    });

    it('never declines an out-of-scope request it is not sure of', async () => {
      // A wrongly declined furniture lead never comes back to tell us. With the acknowledgement
      // on (shipped on since 2026-10-21) the sender hears a plain acknowledgement, never the
      // decline; with it off, nothing at all. Either way the message is forwarded.
      const { service } = harness({
        classification: classification({ category: 'OTHERS', others_reason: 'out_of_scope', confidence: 'medium' }),
      });
      const acknowledged = await service.process({ message: 'Ada kasur?' });
      expect(acknowledged.plan.auto_reply.reason).not.toBe('others_out_of_scope');
      expect(acknowledged.plan.auto_reply.text ?? '').not.toContain('tidak menyediakan barang tersebut');
      expect(acknowledged.plan.forward.send).toBe(true);

      const original = policies.get('FALLBACK_POLICY') as { fallback: Record<string, unknown> };
      policies.set('FALLBACK_POLICY', { ...original, fallback: { ...original.fallback, others_auto_ack: false } });
      try {
        const silent = await harness({
          classification: classification({ category: 'OTHERS', others_reason: 'out_of_scope', confidence: 'medium' }),
        }).service.process({ message: 'Ada kasur?' });
        expect(silent.plan.auto_reply).toMatchObject({ send: false, reason: 'others_reason_is_silent' });
      } finally {
        policies.set('FALLBACK_POLICY', original);
      }
    });

    it('asks what a caption-less file is about', async () => {
      const { service } = harness({
        classification: classification({ category: 'OTHERS', others_reason: 'media_no_caption', confidence: 'high', needs_manual_review: true }),
      });
      const result = await service.process({ message: '[document]' });
      expect(result.plan.auto_reply).toMatchObject({ send: true, reason: 'others_media_no_caption' });
      expect(result.plan.auto_reply.text).toContain('berkas Anda sudah kami terima');
      expect(result.plan.forward.send).toBe(true);
    });

    it.each(['spam', 'greeting', 'admin'] as const)('says nothing at all to %s, and keeps it from the PIC', async (reason) => {
      const { service } = harness({ classification: classification({ category: 'OTHERS', others_reason: reason, confidence: 'high' }) });
      const result = await service.process({ message: 'Promo pinjaman!' });
      expect(result.plan.auto_reply.send).toBe(false);
      expect(result.plan.forward).toMatchObject({ send: false, reason: 'others_reason_not_forwarded' });
    });

    describe('OTHERS forwarding (2026-10-20)', () => {
      const others = (patch: Partial<CategoryClassification> = {}) =>
        classification({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low', needs_manual_review: true, ...patch });

      it('keeps an unplaceable message from the PIC by default', async () => {
        const { service } = harness({ classification: others() });
        const result = await service.process({ message: 'kak' });
        expect(result.plan.forward).toMatchObject({ send: false, reason: 'others_reason_not_forwarded' });
        expect(result.route.pic).toBeNull();
      });

      it.each([
        ['a warning label', { flags: ['human_requested'] }],
        ['a complaint', { is_complaint: true }],
      ] as const)('still forwards a message with %s', async (_label, patch) => {
        const { service } = harness({ classification: others(patch as Partial<CategoryClassification>) });
        const result = await service.process({ message: 'mana orangnya?!' });
        expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-others' });
      });

      it('still forwards a message that came with an attachment', async () => {
        const { service } = harness({ classification: others({ others_reason: 'spam', confidence: 'high' }) });
        const result = await service.process({ message: 'brosur', attachment: { type: 'document', mime_type: 'application/pdf' } });
        expect(result.plan.forward.send).toBe(true);
      });

      it('still forwards a business enquiry the classifier recognised but was unsure of', async () => {
        const { service } = harness({ classification: { ...others(), low_confidence_guess: 'SALES' } as CategoryClassification });
        const result = await service.process({ message: 'harga yang kemarin berapa ya' });
        expect(result.plan.forward.send).toBe(true);
      });

      it('still forwards everything classified during an outage, because nothing read it', async () => {
        const { service } = harness({ classification: { ...others(), classification_failed: true } as CategoryClassification });
        const result = await service.process({ message: 'Mau pesan 200 pintu' });
        expect(result.plan.forward.send).toBe(true);
      });

      it('forwards a request for something Integra does not sell', async () => {
        const { service } = harness({ classification: others({ others_reason: 'out_of_scope', confidence: 'high', needs_manual_review: false }) });
        const result = await service.process({ message: 'Ada kasur spring bed?' });
        expect(result.plan.forward.send).toBe(true);
      });

      it('follows the published switch when someone turns a reason back on', async () => {
        const original = policies.get('EXECUTABLE') as { routing: Record<string, unknown> };
        policies.set('EXECUTABLE', { ...original, routing: { ...original.routing, others_forwards: { ...(original.routing.others_forwards as object), unclear: true } } });
        try {
          const { service } = harness({ classification: others() });
          const result = await service.process({ message: 'kak' });
          expect(result.plan.forward.send).toBe(true);
        } finally {
          policies.set('EXECUTABLE', original);
        }
      });
    });

    it('answers an outsider asking about a named employee with the HR template only, and still forwards it to HR', async () => {
      const { service, llm } = harness({
        classification: classification({ category: 'HR', flags: ['employee_inquiry'], confidence: 'high' }),
      });
      const result = await service.process({ message: 'Apakah Budi Santoso bekerja di sana? Ini soal tunggakan kreditnya.' });
      // The approved wording, never a generated one: a model acknowledging "is Budi working there?"
      // can slip into confirming it. And no PIC number for whoever is asking.
      expect(result.plan.auto_reply).toMatchObject({
        send: true, includes_pic_contact: false, reason: 'employee_inquiry_template',
        text: 'Terima kasih, pesan Anda sudah kami terima dan diteruskan ke tim HR untuk ditinjau.',
      });
      expect(result.plan.auto_reply.text).not.toMatch(/Kontak PIC|Budi/);
      expect(llm.chat).not.toHaveBeenCalled();
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-hr' });
    });

    it('answers the same question in English with the English HR template', async () => {
      const { service, llm } = harness({
        classification: classification({ category: 'HR', language: 'en', flags: ['employee_inquiry'], confidence: 'high' }),
      });
      const result = await service.process({ message: 'Does John work at your company? We are verifying his loan.' });
      expect(result.plan.auto_reply).toMatchObject({
        send: true, includes_pic_contact: false,
        text: 'Thank you, your message has been received and passed to our HR team for review.',
      });
      expect(llm.chat).not.toHaveBeenCalled();
    });

    describe('a report of misconduct by an employee', () => {
      const WAREHOUSE = 'Saya karyawan gudang, supervisor saya Pak Joko sering menjual kayu produksi keluar tanpa izin. Saya takut kalau ketahuan.';
      const CARING = 'Terima kasih sudah mempercayakan laporan ini kepada kami. Kami memahami ini tidak mudah untuk disampaikan. Laporan Anda sudah kami terima dan akan ditangani, dan tim terkait akan menghubungi Anda untuk informasi lebih lanjut.';
      const TEMPLATE_ID = 'Terima kasih sudah mempercayakan laporan ini kepada kami. Laporan Anda sudah kami terima dan akan ditangani, dan tim terkait akan menghubungi Anda untuk informasi lebih lanjut.';
      const report = (patch: Partial<CategoryClassification> = {}) => classification({ category: 'HR', flags: ['misconduct_report'], summary: 'Employee reports a supervisor selling wood.', ...patch });

      it('answers with a personal generated reply, without a PIC contact, and forwards to HR_MISCONDUCT', async () => {
        const { service, llm, picRegistry } = harness({ classification: report(), llmAnswer: CARING });
        const result = await service.process({ message: WAREHOUSE });

        expect(result.plan.auto_reply).toMatchObject({
          send: true, text: CARING, includes_pic_contact: false, reason: 'misconduct_report_reply', generated: true,
        });
        expect(result.plan.auto_reply.text).not.toMatch(/Kontak PIC|628000000001/);
        expect(result.route).toMatchObject({ category: 'HR', routing_key: 'HR_MISCONDUCT', desk_fallback_reason: null });
        expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-hr_misconduct' });
        expect(picRegistry.resolveChainByKey).toHaveBeenCalledWith('HR_MISCONDUCT');
        // The rules are in the prompt, and the sender's message is the only thing about them in it.
        const [messages, options] = llm.chat.mock.calls[0]! as [Array<{ role: string; content: string }>, Record<string, unknown>];
        const system = messages.find((m) => m.role === 'system')!.content;
        expect(system).toContain('Follow this approved reply closely');
        expect(system).toContain('at most ONE short, natural sentence or clause of concern');
        expect(system).toContain('the relevant team will contact the sender for further information is wanted');
        expect(system).toContain('Never name, describe or identify the person reported');
        expect(system).toContain('Never promise a sanction');
        expect(system).toContain('Never ask the sender for or invite more information of any kind');
        expect(system).toContain('Never ask a question.');
        expect(system).not.toMatch(/You may invite them/);
        expect(system).toContain(TEMPLATE_ID);
        expect(messages.find((m) => m.role === 'user')!.content).toContain(WAREHOUSE);
        expect(options).toMatchObject({ purpose: 'reply' });
      });

      it('files a report as HR even when the model chose another category', async () => {
        const { service } = harness({ classification: report({ category: 'SALES', product_category: 'doors' }), llmAnswer: CARING });
        const result = await service.process({ message: 'Sales kalian minta DP ke rekening pribadinya.' });
        expect(result.route).toMatchObject({ category: 'HR', routing_key: 'HR_MISCONDUCT', product_group: null });
        expect(result.conversation.mode).not.toBe('intake_ask');
      });

      it('goes to Internal Audit once that category is live, unless it was filed with HR', async () => {
        for (const chosen of ['SALES', 'INTERNAL_AUDIT'] as const) {
          const { service, picRegistry } = harness({ audit: true, classification: report({ category: chosen as never }), llmAnswer: CARING });
          picRegistry.resolveChainByKey.mockImplementation(async (key: string) => (key.endsWith('_MISCONDUCT') ? [] : [picFor(key)]));
          const result = await service.process({ message: WAREHOUSE });
          expect(result.classification.category).toBe('INTERNAL_AUDIT');
          expect(result.route).toMatchObject({ category: 'INTERNAL_AUDIT', routing_key: 'INTERNAL_AUDIT_MISCONDUCT', desk_fallback_reason: null });
          expect(result.plan.auto_reply).toMatchObject({ send: true, text: CARING, includes_pic_contact: false });
          expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-internal_audit' });
          expect(picRegistry.resolveChainByKey).not.toHaveBeenCalledWith('HR');
          expect(picRegistry.resolveChainByKey).not.toHaveBeenCalledWith('HR_MISCONDUCT');
        }
      });

      it('keeps a report filed with HR there, beside Internal Audit (2026-12-23)', async () => {
        const { service, picRegistry } = harness({ audit: true, classification: report({ category: 'HR', report_type: 'conduct' }), llmAnswer: CARING });
        picRegistry.resolveChainByKey.mockImplementation(async (key: string) => (key.endsWith('_MISCONDUCT') ? [] : [picFor(key)]));
        const result = await service.process({ message: WAREHOUSE });
        expect(result.route).toMatchObject({ category: 'HR', routing_key: 'HR_MISCONDUCT' });
        expect(result.plan.auto_reply).toMatchObject({ send: true, text: CARING, includes_pic_contact: false });
        expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-hr' });
      });

      it('names nobody from HR when Internal Audit has no PIC, and still answers and forwards', async () => {
        const { service, picRegistry } = harness({ audit: true, classification: report({ category: 'INTERNAL_AUDIT' as never }), llmAnswer: CARING });
        picRegistry.resolveChainByKey.mockImplementation(async (key: string) => (key.startsWith('INTERNAL_AUDIT') ? [] : [picFor(key)]));
        const result = await service.process({ message: WAREHOUSE });
        expect(result.route).toMatchObject({ pic: null, desk_fallback_reason: 'no_active_pic_in_misconduct_desk' });
        expect(result.plan.auto_reply.send).toBe(true);
        expect(result.plan.forward).toMatchObject({ send: true, pic_id: null, reason: 'no_active_pic' });
      });

      it('leaves an ordinary HR message with HR, and an old HR report with the PIC who has it', async () => {
        const ordinary = harness({ audit: true, classification: classification({ category: 'HR' }) });
        expect((await ordinary.service.process({ message: 'Bagaimana cara mengajukan cuti?' })).route.routing_key).toBe('HR');
        const old = harness({
          audit: true, classification: classification({ category: 'HR' }),
          session: { status: 'HANDED_OVER', intake: null, matter: { category: 'HR', routing_key: 'HR_MISCONDUCT', pic_id: 'pic-hr_misconduct', pic_name: 'HR_MISCONDUCT PIC', handed_over_at: new Date().toISOString() } },
        });
        const result = await old.service.process({ message: 'Ini fotonya', conversation_id: 'c-1' });
        expect(result.route.routing_key).toBe('HR_MISCONDUCT');
        expect(result.plan.forward.pic_id).toBe('pic-hr_misconduct');
      });

      it('falls back to the HR desk while nobody staffs HR_MISCONDUCT, keeping the desk of record', async () => {
        const { service, picRegistry } = harness({ classification: report(), llmAnswer: CARING });
        picRegistry.resolveChainByKey.mockImplementation(async (key: string) => (key === 'HR_MISCONDUCT' ? [] : [picFor(key)]));
        const result = await service.process({ message: WAREHOUSE });
        expect(result.route).toMatchObject({ routing_key: 'HR_MISCONDUCT', desk_fallback_reason: 'no_active_pic_in_misconduct_desk' });
        expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-hr' });
      });

      it.each([
        ['the name of the person reported', 'Laporan Anda tentang Pak Joko sudah kami terima dan ditangani secara rahasia.', 'names_reported_person'],
        ['a phone number', 'Laporan Anda ditangani secara rahasia. Silakan hubungi 0812 3456 7890.', 'contains_phone_number'],
        ['a promised sanction', 'Laporan Anda ditangani secara rahasia dan pelaku akan dipecat.', 'promises_outcome'],
        ['a promised time', 'Laporan Anda ditangani secara rahasia dalam 2 hari kerja.', 'promises_time'],
        ['a request for more detail', 'Laporan Anda ditangani secara rahasia. Bila berkenan, Anda dapat menambahkan detail seperti waktu, tempat, atau bukti melalui chat ini.', 'asks_for_more_information'],
        ['a question', 'Laporan Anda ditangani secara rahasia. Kapan kejadiannya?', 'asks_for_more_information'],
        ['overdone empathy', 'Terima kasih sudah berani menyampaikan hal ini kepada kami. Kami turut prihatin dan sangat menyesal mendengar apa yang Anda alami, keselamatan dan kenyamanan Anda sangat penting bagi kami. Laporan Anda sudah kami terima dan akan ditangani.', 'overdone_empathy'],
      ])('sends the approved template when the generated reply contains %s', async (_label, answer, error) => {
        const { service } = harness({ classification: report(), llmAnswer: answer });
        const result = await service.process({ message: WAREHOUSE });
        expect(result.plan.auto_reply).toMatchObject({
          send: true, text: TEMPLATE_ID, includes_pic_contact: false, reason: 'misconduct_report_template', generated: false,
        });
        expect(result.validation.errors).toContain(error);
        expect(result.plan.forward.send).toBe(true);
      });

      it('sends the approved template in the sender language when the model call fails', async () => {
        const { service } = harness({ classification: report({ language: 'en' }), llmFails: true });
        const result = await service.process({ message: 'I want to report harassment by one of your employees.' });
        expect(result.plan.auto_reply).toMatchObject({
          send: true, reason: 'misconduct_report_template', includes_pic_contact: false,
          text: 'Thank you for trusting us with this report. Your report has been received and will be handled, and the relevant team will contact you for further information.',
        });
        expect(result.plan.forward.send).toBe(true);
      });

      it('takes the misconduct path when the message also asks about an employee', async () => {
        const { service, llm } = harness({ classification: report({ flags: ['employee_inquiry', 'misconduct_report'] }), llmAnswer: CARING });
        const result = await service.process({ message: 'Apakah Pak Joko benar karyawan di sana? Dia minta uang ke saya.' });
        expect(result.plan.auto_reply).toMatchObject({ reason: 'misconduct_report_reply', includes_pic_contact: false });
        expect(result.route.routing_key).toBe('HR_MISCONDUCT');
        expect(llm.chat).toHaveBeenCalledTimes(1);
      });

      it('leaves a question about an employee, without a report, on the HR template as before', async () => {
        const { service, llm } = harness({ classification: classification({ category: 'HR', flags: ['employee_inquiry'] }) });
        const result = await service.process({ message: 'Apakah Budi Santoso bekerja di sana?' });
        expect(result.plan.auto_reply).toMatchObject({
          reason: 'employee_inquiry_template', includes_pic_contact: false,
          text: 'Terima kasih, pesan Anda sudah kami terima dan diteruskan ke tim HR untuk ditinjau.',
        });
        expect(result.route).toMatchObject({ routing_key: 'HR', desk_fallback_reason: null });
        expect(result.plan.forward.pic_id).toBe('pic-hr');
        expect(llm.chat).not.toHaveBeenCalled();
      });

      it('relays a follow-up to the PIC who has the report, under HR_MISCONDUCT, even when it reads as Sales', async () => {
        const { service, llm } = harness({
          classification: classification({ category: 'SALES', flags: [] }),
          session: {
            status: 'HANDED_OVER', intake: null,
            matter: { category: 'HR', routing_key: 'HR_MISCONDUCT', pic_id: 'pic-hr_misconduct', pic_name: 'HR_MISCONDUCT PIC', handed_over_at: new Date().toISOString() },
          },
        });
        const result = await service.process({ message: 'Ini fotonya waktu kayu dinaikkan ke truk, harga kayunya juga murah', conversation_id: 'c-1' });
        expect(result.conversation).toMatchObject({ mode: 'relay', new_matter: false });
        expect(result.route.routing_key).toBe('HR_MISCONDUCT');
        expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-hr_misconduct' });
        expect(result.plan.auto_reply.send).toBe(false);
        expect(llm.chat).not.toHaveBeenCalled();
      });

      it('starts a new matter when a report arrives in a conversation another PIC holds', async () => {
        const { service } = harness({
          classification: report(),
          llmAnswer: CARING,
          session: { status: 'HANDED_OVER', intake: null, matter: { category: 'HR', routing_key: 'HR', pic_id: 'pic-hr', pic_name: 'HR PIC', handed_over_at: new Date().toISOString() } },
        });
        const result = await service.process({ message: WAREHOUSE, conversation_id: 'c-1' });
        expect(result.conversation.new_matter).toBe(true);
        expect(result.route.routing_key).toBe('HR_MISCONDUCT');
        expect(result.plan.forward.pic_id).toBe('pic-hr_misconduct');
      });
    });

    it('passes the complaint tone through to the prompt', async () => {
      const { service, llm } = harness({ classification: classification({ category: 'SALES', is_complaint: true }) });
      await service.process({ message: 'Meja yang dikirim patah.' });
      const system = (llm.chat.mock.calls[0]![0] as Array<{ role: string; content: string }>).find((m) => m.role === 'system')!;
      expect(system.content).toContain('COMPLAINT:');
    });

    it('covers every category in the matrix', async () => {
      for (const category of MESSAGE_CATEGORIES) {
        // Intake off, so this stays a test of the action matrix rather than of the intake.
        const { service } = harness({
          classification: classification({ category, has_cv: false }),
          llmAnswer: category === 'JOB' ? JOB_REPLY : undefined,
          intake: false,
        });
        const result = await service.process({ message: 'pesan' });
        expect(result.plan.forward.send).toBe(true);
        expect(result.plan.auto_reply.send).toBe(category !== 'OTHERS');
        expect(result.plan.auto_reply.includes_pic_contact).toBe(category !== 'OTHERS');
      }
    });

    it('appends the contact deterministically: the number never reaches the model', async () => {
      const { service, llm } = harness({ intake: false });
      const result = await service.process({ message: 'Ada meja?' });
      const prompt = (llm.chat.mock.calls[0]![0] as Array<{ content: string }>).map((message) => message.content).join('\n');
      expect(prompt).not.toContain(PIC_NUMBER);
      expect(prompt).toContain('Never write a phone number');
      // Yet the delivered text carries the number, digit for digit, from pic_contacts.
      expect(result.plan.auto_reply.text).toContain(PIC_NUMBER);
    });
  });

  describe('auto-reply generation', () => {
    /**
     * The acknowledgement path, exercised with the intake switched off. SALES opens an intake
     * now, so this is what the other categories take — and what SALES itself takes when the
     * master switch in sales-intake.yaml is off.
     */
    const ack = (options: Parameters<typeof harness>[0] = {}) => harness({ ...options, intake: false });

    it('asks for a token budget that leaves room for adaptive thinking', async () => {
      const { service, llm } = ack();
      await service.process({ message: 'Ada meja?' });
      expect(llm.chat.mock.calls[0]![1]).toMatchObject({ purpose: 'reply', max_tokens: 2048, thinking: true, effort: 'low' });
    });

    it('marks the stable system block for caching and keeps volatile content after it', async () => {
      const { service, llm } = ack({ knowledge: [{ document: { pageContent: 'Katalog seri A.' } }] });
      await service.process({ message: 'Ada meja kantor?' });
      const [system, user] = llm.chat.mock.calls[0]![0];
      expect(system.role).toBe('system');
      expect(system.cache).toBe(true);
      expect(system.content).not.toContain('Ada meja kantor?');
      expect(system.content).not.toContain('Katalog seri A.');
      expect(user.role).toBe('user');
      expect(user.content).toContain('Ada meja kantor?');
      expect(user.content).toContain('Katalog seri A.');
    });

    it('keeps the cached prefix byte-identical across two different senders', async () => {
      const { service, llm } = ack();
      await service.process({ message: 'Ada meja kantor?' });
      await service.process({ message: 'Butuh kayu jati 5 kubik.' });
      expect(llm.chat.mock.calls[1]![0][0].content).toBe(llm.chat.mock.calls[0]![0][0].content);
    });

    it('surfaces cache_read_input_tokens so a dead cache is visible', async () => {
      const { service } = ack();
      const result = await service.process({ message: 'Ada meja?' });
      expect(result.debug.usage?.cache_read_input_tokens).toBe(850);
    });

    it('replies in the sender language, and a zh reply stays in zh', async () => {
      const { service } = ack({
        classification: classification({ language: 'zh' }),
        llmAnswer: '感谢您的联系，我们已收到您的信息并转交给相关团队，他们会直接与您联系。',
      });
      const result = await service.process({ message: '你们有办公桌吗？' });
      expect(result.plan.auto_reply.language).toBe('zh');
      expect(result.validation.valid).toBe(true);
      expect(result.plan.auto_reply.text).toContain('感谢');
    });

    it('rejects an English reply to a Chinese sender and uses the configured zh template', async () => {
      const { service } = ack({
        classification: classification({ language: 'zh' }),
        llmAnswer: 'Thank you for contacting us, our team will follow up with you directly and shortly.',
      });
      const result = await service.process({ message: '你们有办公桌吗？' });
      expect(result.validation.errors).toContain('unexpected_response_language');
      expect(result.plan.auto_reply).toMatchObject({ send: true, reason: 'template_fallback' });
      expect(result.plan.auto_reply.text).toMatch(/\p{Script=Han}/u);
    });

    it('falls back to the approved template when generation fails', async () => {
      const { service } = ack({ llmFails: true });
      const result = await service.process({ message: 'Ada meja?' });
      expect(result.plan.auto_reply).toMatchObject({ send: true, reason: 'template_fallback' });
      expect(result.plan.auto_reply.text).toContain('Sales');
      expect(result.validation.errors).toContain('generation_failed');
      // The message still reaches a PIC even though generation failed.
      expect(result.plan.forward.send).toBe(true);
    });

    it('rejects a reply carrying a bracket placeholder', async () => {
      const { service } = ack({ llmAnswer: 'Terima kasih [nama], pesan Anda kami teruskan ke tim kami.' });
      const result = await service.process({ message: 'Ada meja?' });
      expect(result.validation.errors).toContain('placeholder_text');
      expect(result.plan.auto_reply.reason).toBe('template_fallback');
    });
  });

  describe('the SALES intake', () => {
    const sales = (patch: Partial<CategoryClassification> = {}) => classification({ category: 'SALES', ...patch });

    it('asks the checklist on first contact and forwards nothing yet', async () => {
      const { service, llm } = harness({ classification: sales() });
      const result = await service.process({ message: 'Butuh lemari pakaian 50 unit', conversation_id: 'c-1' });

      expect(result.conversation).toMatchObject({ mode: 'intake_ask', new_matter: false });
      expect(result.plan.auto_reply.send).toBe(true);
      expect(result.plan.auto_reply.text).toContain('Terima kasih sudah menghubungi Integra Group');
      // No contact and no forward: the PIC hears about this once, with the answers attached.
      expect(result.plan.auto_reply.includes_pic_contact).toBe(false);
      expect(result.plan.forward.send).toBe(false);
      // The questions are policy text, so no reply is generated.
      expect(llm.chat).not.toHaveBeenCalled();
    });

    it('hands over with the collected checklist once nothing is missing', async () => {
      const { service } = harness({
        classification: sales(),
        extraction: { scope: 'short', fields: { items: 'lemari pakaian', material: 'kayu jati', quantity: '50 unit', lead_time: 'Desember', certification: 'tidak perlu' }, buyer_cannot_answer: false },
      });
      const result = await service.process({ message: 'Lemari pakaian 50 unit, Desember', conversation_id: 'c-1' });

      expect(result.conversation).toMatchObject({ mode: 'handover', handover_reason: 'complete' });
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-sales' });
      expect(result.plan.forward.summary).toContain('lemari pakaian');
      // Only now does the buyer get a name and a number to call.
      expect(result.plan.auto_reply.includes_pic_contact).toBe(true);
      expect(result.plan.auto_reply.text).toContain(PIC_NUMBER);
    });

    it('continues an intake that is already under way instead of starting over', async () => {
      const { service } = harness({
        classification: sales(),
        session: { status: 'INTAKE', intake: { scope: 'short', fields: { items: 'lemari' }, asked_turns: 1, started_at: new Date().toISOString(), updated_at: new Date().toISOString() }, matter: null },
      });
      const result = await service.process({ message: '50 unit', conversation_id: 'c-1' });
      expect(result.conversation.intake_state?.asked_turns).toBe(2);
      expect(result.conversation.intake_state?.fields.items).toBe('lemari');
    });

    it('never questions a complaint; it answers with empathy and forwards at once', async () => {
      const { service, llm } = harness({ classification: sales({ is_complaint: true }) });
      const result = await service.process({ message: 'Meja yang dikirim patah', conversation_id: 'c-1' });

      expect(result.conversation).toMatchObject({ mode: 'handover', handover_reason: 'complaint' });
      expect(result.plan.forward.send).toBe(true);
      // The acknowledgement path, which is the one carrying the complaint tone.
      expect(llm.chat).toHaveBeenCalled();
      expect(result.plan.auto_reply.includes_pic_contact).toBe(true);
    });

    it('carries answers already collected into a handover the buyer cut short', async () => {
      const { service } = harness({
        classification: sales({ flags: ['human_requested'] }),
        session: { status: 'INTAKE', intake: { scope: 'short', fields: { items: 'kursi rotan' }, asked_turns: 2, started_at: new Date().toISOString(), updated_at: new Date().toISOString() }, matter: null },
      });
      const result = await service.process({ message: 'Saya mau bicara dengan orangnya saja', conversation_id: 'c-1' });
      expect(result.conversation).toMatchObject({ mode: 'handover', handover_reason: 'flagged' });
      expect(result.plan.forward.summary).toContain('kursi rotan');
    });

    it('relays a follow-up to the PIC who already has the matter, in silence', async () => {
      const { service, llm } = harness({
        classification: sales(),
        session: { status: 'HANDED_OVER', intake: null, matter: { category: 'SALES', routing_key: 'SALES', pic_id: 'pic-sales', pic_name: 'Sales PIC', handed_over_at: new Date().toISOString() } },
      });
      const result = await service.process({ message: 'Oh ya, tujuannya Jerman', conversation_id: 'c-1' });

      expect(result.conversation.mode).toBe('relay');
      expect(result.plan.auto_reply).toMatchObject({ send: false, reason: 'handed_over_relay' });
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-sales' });
      expect(llm.chat).not.toHaveBeenCalled();
    });

    it.each([
      ['thanks', 'ok terima kasih', {}, false],
      ['a greeting', 'Selamat pagi kak', { others_reason: 'greeting' }, false],
      ['spam', 'Promo pinjaman cepat cair', { others_reason: 'spam' }, false],
      ['a question read as a greeting', 'Pagi, kapan bisa dikirim?', { others_reason: 'greeting' }, true],
      ['a detail nobody could place', 'finishing walnut', { others_reason: 'unclear' }, true],
      ['thanks with a warning label', 'ok', { others_reason: 'greeting', flags: ['legal_threat'] }, true],
    ])('after the handover, %s: the PIC is mailed only when there is something new', async (_name, message, patch, send) => {
      const { service } = harness({
        classification: classification({ category: 'OTHERS', confidence: 'high', others_reason: 'greeting', ...patch } as never),
        session: { status: 'HANDED_OVER', intake: null, matter: { category: 'SALES', routing_key: 'SALES', pic_id: 'pic-sales', pic_name: 'Sales PIC', handed_over_at: new Date().toISOString() } },
      });
      const result = await service.process({ message, conversation_id: 'c-1' });
      expect(result.conversation.mode).toBe('relay');
      expect(result.classification.category).toBe('SALES');
      expect(result.plan.forward).toMatchObject(send ? { send: true, pic_id: 'pic-sales' } : { send: false, reason: 'follow_up_nothing_new' });
      const withFile = await service.process({ message, conversation_id: 'c-1', attachment: { type: 'document', filename: 'po.pdf' } as never });
      expect(withFile.plan.forward.send).toBe(true);
    });

    it('relays to the desk that holds the matter, not the one this message implies', async () => {
      // "Oh ya, finishing walnut" classifies as OTHERS on its own. Routing it on that would send
      // a live enquiry's follow-up to the General PIC instead of the salesperson holding it.
      const { service } = harness({
        classification: classification({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low' }),
        session: {
          status: 'HANDED_OVER', intake: null,
          matter: { category: 'SALES', routing_key: 'SALES_DOORS', pic_id: 'pic-sales_doors', pic_name: 'Doors PIC', handed_over_at: new Date().toISOString() },
        },
      });
      const result = await service.process({ message: 'Oh ya, finishing warna walnut ya', conversation_id: 'c-1' });

      expect(result.conversation.mode).toBe('relay');
      expect(result.route.routing_key).toBe('SALES_DOORS');
      expect(result.plan.forward.pic_id).toBe('pic-sales_doors');
      // Filed under the matter too, so the report counts one Sales conversation, not a Sales
      // enquiry plus an unrelated OTHERS message waiting for review.
      expect(result.conversation.label_source).toBe('conversation');
      expect(result.classification).toMatchObject({ category: 'SALES', others_reason: null, needs_manual_review: false });
    });

    it('keeps the warning labels of a relayed follow-up while filing it under the matter', async () => {
      const { service } = harness({
        classification: classification({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low', flags: ['legal_threat_or_abuse'], is_complaint: true }),
        session: { status: 'HANDED_OVER', intake: null, matter: { category: 'SALES', routing_key: 'SALES', pic_id: 'pic-sales', pic_name: 'Sales PIC', handed_over_at: new Date().toISOString() } },
      });
      const result = await service.process({ message: 'kalau tidak dikirim saya lapor', conversation_id: 'c-1' });
      expect(result.classification).toMatchObject({ category: 'SALES', flags: ['legal_threat_or_abuse'], is_complaint: true });
    });

    it.each(['OTHERS', 'SALES'] as const)('treats a %s follow-up as the same matter, not a new one', async (category) => {
      const { service } = harness({
        classification: classification({ category, confidence: category === 'OTHERS' ? 'low' : 'high', others_reason: category === 'OTHERS' ? 'unclear' : null }),
        session: { status: 'HANDED_OVER', intake: null, matter: { category: 'SALES', routing_key: 'SALES', pic_id: 'pic-sales', pic_name: 'Sales PIC', handed_over_at: new Date().toISOString() } },
      });
      const result = await service.process({ message: 'oke makasih', conversation_id: 'c-1' });
      expect(result.conversation.new_matter).toBe(false);
    });

    it('routes the handover on what was collected, not on the last thing typed', async () => {
      // An intake usually ends on "Desember" or "200 unit", which names no product at all.
      // Routing on that message alone put every collected lead on the general Sales desk.
      const { service, classifier } = harness({
        classification: sales(),
        extraction: { scope: 'short', fields: { items: 'pintu hotel', material: 'engineered', quantity: '120 unit', lead_time: 'Desember', certification: 'tidak perlu' }, buyer_cannot_answer: false },
        handoverProduct: { product_category: 'DOORS', product_confidence: 'high', product_reason: 'pintu' },
      });
      const result = await service.process({ message: 'Desember', conversation_id: 'c-1' });

      expect(classifier.classifyProduct).toHaveBeenCalledWith(expect.stringContaining('pintu hotel'));
      expect(result.route.routing_key).toBe('SALES_DOORS');
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-sales_doors' });
    });

    it('keeps the general desk when the collected answers name no product', async () => {
      const { service } = harness({
        classification: sales(),
        extraction: { scope: 'short', fields: { items: 'belum tahu', quantity: '10', lead_time: 'secepatnya' }, buyer_cannot_answer: false },
      });
      const result = await service.process({ message: 'secepatnya', conversation_id: 'c-1' });
      expect(result.route.routing_key).toBe('SALES');
    });

    it('notices a changed subject while the intake is still running', async () => {
      // `matter` is only written at handover, so reading it alone meant a buyer who switched to
      // asking about jobs mid-intake was never noticed and the answers were abandoned.
      const { service } = harness({
        classification: classification({ category: 'JOB' }),
        llmAnswer: JOB_REPLY,
        session: {
          status: 'INTAKE', matter: null,
          intake: { scope: 'short', fields: { items: 'lemari' }, asked_turns: 1, started_at: new Date().toISOString(), updated_at: new Date().toISOString() },
        },
      });
      const result = await service.process({ message: 'Apakah ada lowongan admin?', conversation_id: 'c-1' });
      expect(result.conversation.new_matter).toBe(true);
    });

    it('starts a new matter when the sender changes the subject', async () => {
      const { service } = harness({
        classification: classification({ category: 'JOB' }),
        llmAnswer: JOB_REPLY,
        session: { status: 'HANDED_OVER', intake: null, matter: { category: 'SALES', routing_key: 'SALES', pic_id: 'pic-sales', pic_name: 'Sales PIC', handed_over_at: new Date().toISOString() } },
      });
      const result = await service.process({ message: 'Apakah ada lowongan admin?', conversation_id: 'c-1' });

      expect(result.conversation.new_matter).toBe(true);
      // A job application must not land silently on the Sales desk without the career link.
      expect(result.plan.auto_reply.send).toBe(true);
      expect(result.plan.auto_reply.text).toContain(CAREER_LINK);
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-job' });
    });

    describe('an OTHERS conversation the customer then explains (2026-10-30)', () => {
      // Three videos without a caption: OTHERS, forwarded to the General PIC, asked what they need.
      const othersMatter = { category: 'OTHERS', routing_key: 'OTHERS', pic_id: 'pic-others', pic_name: 'OTHERS PIC', handed_over_at: new Date().toISOString() };
      const handedOverOthers = { status: 'HANDED_OVER', intake: null, matter: othersMatter };
      const SUPPLIER_TEXT = 'Jika Anda berencana membeli rel geser dan engsel, hubungi pabrik kami';

      it('answers and forwards a clear SUPPLIER message as a first SUPPLIER message, in the same conversation', async () => {
        const { service, llm } = harness({ classification: classification({ category: 'SUPPLIER', summary: 'Supplier offers drawer slides.' }), session: handedOverOthers });
        const result = await service.process({ message: SUPPLIER_TEXT, conversation_id: 'c-1' });

        expect(result.conversation).toMatchObject({ mode: 'single_shot', new_matter: false, refined_from: 'OTHERS', earlier_attachments: true });
        // Labelled by what it says, not filed under the OTHERS matter.
        expect(result.conversation.label_source).toBeUndefined();
        expect(result.classification.category).toBe('SUPPLIER');
        expect(result.route.routing_key).toBe('SUPPLIER');
        expect(result.plan.auto_reply.send).toBe(true);
        expect(llm.chat).toHaveBeenCalled();
        // The SUPPLIER desk, not the General PIC holding the OTHERS matter.
        expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-supplier' });
      });

      it('starts the intake for a clear Sales enquiry, forwarding nothing yet', async () => {
        const { service } = harness({ classification: sales(), session: handedOverOthers });
        const result = await service.process({ message: 'Saya mau pesan 50 lemari seperti di video', conversation_id: 'c-1' });

        expect(result.conversation).toMatchObject({ mode: 'intake_ask', new_matter: false, refined_from: 'OTHERS', earlier_attachments: false });
        expect(result.conversation.intake_state).toMatchObject({ asked_turns: 1 });
        expect(result.plan.auto_reply.send).toBe(true);
        expect(result.plan.forward.send).toBe(false);
      });

      it('hands the intake begun that way over with the earlier files', async () => {
        const started = new Date().toISOString();
        const { service } = harness({
          classification: sales(),
          extraction: { scope: 'short', fields: { items: 'lemari', material: 'kayu jati', quantity: '50 unit', lead_time: 'Desember', certification: 'tidak perlu' }, buyer_cannot_answer: false },
          session: {
            status: 'INTAKE', matter: null,
            intake: { scope: 'short', fields: { items: 'lemari' }, asked_turns: 1, started_at: started, updated_at: started },
            refined: { from: 'OTHERS', others_reason: 'media_no_caption', to: 'SALES', inbound_message_id: 'm-2', at: started },
          },
        });
        const result = await service.process({ message: 'Desember, kayu jati', conversation_id: 'c-1' });
        expect(result.conversation).toMatchObject({ mode: 'handover', earlier_attachments: true });
        expect(result.conversation.refined_from).toBeUndefined();
        expect(result.plan.forward.send).toBe(true);
      });

      it.each([
        ['still OTHERS', classification({ category: 'OTHERS', others_reason: 'media_no_caption', confidence: 'high' })],
        ['a low-confidence guess', classification({ category: 'SUPPLIER', confidence: 'low' })],
      ])('relays %s to the PIC holding the OTHERS matter, as before', async (_name, reading) => {
        const { service, llm } = harness({ classification: reading, session: handedOverOthers });
        const result = await service.process({ message: '[video]', conversation_id: 'c-1' });

        expect(result.conversation).toMatchObject({ mode: 'relay', new_matter: false, label_source: 'conversation' });
        expect(result.conversation.refined_from).toBeUndefined();
        expect(result.classification.category).toBe('OTHERS');
        expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-others' });
        expect(llm.chat).not.toHaveBeenCalled();
      });
    });

    describe('with SALES_INTAKE_REPLY_MODE=llm', () => {
      beforeEach(() => { process.env.SALES_INTAKE_REPLY_MODE = 'llm'; });
      afterEach(() => { process.env.SALES_INTAKE_REPLY_MODE = 'template'; });

      const userPrompt = (llm: { chat: { mock: { calls: unknown[][] } } }) =>
        (llm.chat.mock.calls[0]![0] as Array<{ role: string; content: string }>).find((message) => message.role === 'user')!.content;

      it('lets the model word the question, answering what the buyer said, while the code decides', async () => {
        const { service, llm } = harness({
          classification: sales(),
          llmAnswer: 'Waktu produksinya nanti dikonfirmasi tim Sales kami ya. Proyek hotelnya butuh barang kapan?',
          session: { status: 'INTAKE', intake: { scope: 'short', fields: { items: 'pintu kamar hotel', material: 'engineered', quantity: '120 unit' }, asked_turns: 1, started_at: new Date().toISOString(), updated_at: new Date().toISOString() }, matter: null },
        });
        const result = await service.process({ message: 'brpa lama yang integra bisa', conversation_id: 'c-1' });

        expect(result.conversation).toMatchObject({ mode: 'intake_ask' });
        expect(result.conversation.intake_state?.asked_turns).toBe(2);
        expect(result.plan.forward.send).toBe(false);
        expect(result.plan.auto_reply).toMatchObject({ send: true, generated: true, reason: 'intake_question' });
        expect(result.plan.auto_reply.text).toBe('Waktu produksinya nanti dikonfirmasi tim Sales kami ya. Proyek hotelnya butuh barang kapan?');
        // Recorded in llm_calls as a reply, like the acknowledgement.
        expect(llm.chat.mock.calls[0]![1]).toMatchObject({ purpose: 'reply' });
        // The model is told what is already known and which single detail is still wanted.
        const prompt = userPrompt(llm);
        expect(prompt).toContain('brpa lama yang integra bisa');
        expect(prompt).toContain('120 unit');
        expect(prompt).toContain('Kapan kira-kira barangnya Anda butuhkan?');
        expect(prompt).toContain('do not greet');
      });

      it('appends the PIC contact after a generated handover, so the number is never the model\'s', async () => {
        const { service } = harness({
          classification: sales(),
          llmAnswer: 'Siap, terima kasih atas detailnya. Kebutuhan Anda kami teruskan ke tim Sales dan mereka akan menghubungi Anda.',
          extraction: { scope: 'short', fields: { items: 'lemari pakaian', material: 'kayu jati', quantity: '50 unit', lead_time: 'Desember', certification: 'tidak perlu' }, buyer_cannot_answer: false },
        });
        const result = await service.process({ message: 'Lemari pakaian 50 unit, Desember', conversation_id: 'c-1' });

        expect(result.conversation).toMatchObject({ mode: 'handover', handover_reason: 'complete' });
        expect(result.plan.auto_reply.generated).toBe(true);
        expect(result.plan.auto_reply.text).toMatch(/^Siap, terima kasih atas detailnya\./);
        expect(result.plan.auto_reply.text).toContain(PIC_NUMBER);
        expect(result.plan.forward.send).toBe(true);
      });

      it('falls back to the policy wording when the model is unavailable', async () => {
        const { service } = harness({ classification: sales(), llmFails: true });
        const result = await service.process({ message: 'Butuh lemari pakaian 50 unit', conversation_id: 'c-1' });

        expect(result.plan.auto_reply.generated).toBe(false);
        expect(result.plan.auto_reply.text).toContain('Terima kasih sudah menghubungi Integra Group');
        expect(result.validation).toMatchObject({ valid: false, errors: ['generation_failed'] });
      });

      it('rejects a generated reply that carries a phone number', async () => {
        const { service } = harness({
          classification: sales(),
          llmAnswer: 'Untuk detailnya bisa langsung hubungi 0812 3456 7890 ya. Butuh berapa unit?',
        });
        const result = await service.process({ message: 'Butuh lemari pakaian', conversation_id: 'c-1' });

        expect(result.plan.auto_reply.generated).toBe(false);
        expect(result.plan.auto_reply.text).not.toContain('0812');
        expect(result.validation.errors).toContain('contains_phone_number');
      });

      it('rejects a turn that should ask but closes instead, so the buyer is not left waiting', async () => {
        const { service } = harness({
          classification: sales(),
          llmAnswer: 'Baik, dicatat tidak ada sertifikasi khusus. Nanti tim Sales kami akan melanjutkan.',
        });
        const result = await service.process({ message: 'Butuh lemari pakaian', conversation_id: 'c-1' });

        expect(result.conversation.mode).toBe('intake_ask');
        expect(result.plan.auto_reply.generated).toBe(false);
        expect(result.plan.auto_reply.text).toMatch(/\?$/);
        expect(result.validation.errors).toContain('missing_question');
      });

      it('hands a catalogue request straight to Sales, saying Sales will send it', async () => {
        const { service, llm } = harness({
          classification: sales(),
          llmAnswer: 'Selamat pagi Bu, katalog produk akan dikirimkan langsung oleh tim Sales kami.',
          extraction: { scope: 'short', fields: { items: 'furniture kayu outdoor' }, buyer_cannot_answer: false, buyer_request: 'catalog', buyer_asked: false },
        });
        const result = await service.process({ message: 'Bisa kirim katalognya?', conversation_id: 'c-1' });

        expect(result.conversation).toMatchObject({ mode: 'handover', handover_reason: 'buyer_request' });
        expect(result.plan.forward.send).toBe(true);
        expect(result.plan.auto_reply.text).toContain(PIC_NUMBER);
        const prompt = userPrompt(llm);
        expect(prompt).toContain('They asked for katalog produk');
      });

      it('answers a buyer\'s own question without a question back, and rejects one that slips in', async () => {
        const session = { status: 'INTAKE', matter: null, intake: {
          scope: 'short', fields: { items: 'meja' }, asked_turns: 2, unanswered_turns: 0, asked_fields: { material: 1 },
          started_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        } };
        const extraction = { scope: 'short', fields: {}, buyer_cannot_answer: false, buyer_request: null, buyer_asked: true };

        const calm = harness({ classification: sales(), session, extraction, llmAnswer: 'Untuk jadwal produksinya nanti dikonfirmasi langsung oleh tim Sales kami ya.' });
        const answered = await calm.service.process({ message: 'Integra bisa kapan?', conversation_id: 'c-1' });
        expect(answered.conversation.mode).toBe('intake_ask');
        expect(answered.plan.auto_reply).toMatchObject({ generated: true, reason: 'intake_acknowledge' });
        expect(answered.plan.forward.send).toBe(false);

        const pushy = harness({ classification: sales(), session, extraction, llmAnswer: 'Tim Sales akan konfirmasi. Kayunya mau jenis apa?' });
        const rejected = await pushy.service.process({ message: 'Integra bisa kapan?', conversation_id: 'c-1' });
        expect(rejected.validation.errors).toContain('unexpected_question');
        expect(rejected.plan.auto_reply.text).not.toContain('?');
      });
    });
  });

  describe("another category's checklist (Phase 2, item 15)", () => {
    const words = (id: string) => ({ id, en: id, zh: id });
    const checklist = {
      enabled: true,
      fields: [
        { key: 'goods', label: 'Barang', questions: words('Barang apa yang ditawarkan?') },
        { key: 'capacity', label: 'Kapasitas', questions: words('Berapa kapasitas per bulan?') },
      ],
      messages: { opening: words('Terima kasih.'), follow_up: words('Baik.'), handover: words('Sudah kami teruskan.'), handover_early: words('Kami teruskan sekarang.') },
    };
    const withChecklist = async (rule: Record<string, unknown>, run: () => Promise<void>) => {
      const before = policies;
      policies = new Map([...policies].map(([kind, document]) => [kind, structuredClone(document)]));
      (policies.get('SALES_INTAKE') as { sales_intake: Record<string, unknown> }).sales_intake.checklists = { SUPPLIER: checklist };
      const rules = (policies.get('EXECUTABLE') as { routing: { rules: Array<Record<string, unknown>> } }).routing.rules;
      Object.assign(rules.find((entry) => entry.category === 'SUPPLIER')!, rule);
      try { await run(); } finally { policies = before; }
    };
    const on = { auto_reply: true, include_pic_contact: true };
    const supplier = (patch: Partial<CategoryClassification> = {}) => classification({ category: 'SUPPLIER', language: 'id', ...patch });
    const asked = { status: 'INTAKE', matter: null, last_message_at: null, conversation_id: 'c-1', intake: {
      category: 'SUPPLIER', scope: 'short', fields: { goods: 'engsel' }, asked_turns: 1, asked_fields: { goods: 1 },
      started_at: new Date().toISOString(), updated_at: new Date().toISOString(), handover_reason: null, handed_over_at: null,
    } };

    it('asks its first question and forwards nothing yet', () => withChecklist(on, async () => {
      const { service } = harness({ classification: supplier() });
      const result = await service.process({ message: 'Kami mau menawarkan produk' });
      expect(result.plan.auto_reply).toMatchObject({ send: true, text: 'Terima kasih. Barang apa yang ditawarkan?', reason: 'intake_question' });
      expect(result.plan.forward.send).toBe(false);
      expect(result.conversation).toMatchObject({ mode: 'intake_ask', intake_state: { category: 'SUPPLIER' } });
    }));

    it('reads a bare answer as this checklist, and hands over with the summary and the files sent before', () => withChecklist(on, async () => {
      const { service, classifier } = harness({
        classification: supplier({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low' }), session: asked,
        extraction: { fields: { goods: null, capacity: '20.000 pcs' }, buyer_cannot_answer: false, buyer_asked: false },
      });
      const result = await service.process({ message: '20 ribu pcs', conversation_id: 'c-1', message_id: 'm-2' });
      expect(result.classification.category).toBe('SUPPLIER');
      expect(result.plan.forward).toMatchObject({ send: true, pic_name: 'SUPPLIER PIC' });
      expect(result.plan.forward.summary).toContain('- Barang: engsel\n- Kapasitas: 20.000 pcs');
      expect(result.plan.auto_reply.text).toContain('Sudah kami teruskan.');
      expect(result.conversation).toMatchObject({ mode: 'handover', handover_reason: 'complete', earlier_attachments: true });
      // The product desks are for Sales only.
      expect(classifier.classifyProduct).not.toHaveBeenCalled();
    }));

    describe('worded by the model unless told otherwise', () => {
      beforeEach(() => { delete process.env.SALES_INTAKE_REPLY_MODE; });
      afterEach(() => { process.env.SALES_INTAKE_REPLY_MODE = 'template'; });
      const first = { classification: supplier() };

      it('gives the model the question as context, and none about a buyer or Sales', () => withChecklist(on, async () => {
        const llmAnswer = 'Terima kasih sudah menghubungi Integra Group. Boleh tahu produk apa yang ingin ditawarkan?';
        const { service, llm } = harness({ ...first, llmAnswer });
        const result = await service.process({ message: 'Kami mau menawarkan produk' });
        expect(result.plan.auto_reply).toMatchObject({ text: llmAnswer, generated: true, reason: 'intake_question' });
        const prompt = (llm.chat.mock.calls as unknown as Array<[Array<{ content: string }>]>)[0]![0].map((part) => part.content).join('\n');
        expect(prompt).toContain('- Barang: Barang apa yang ditawarkan?');
        expect(prompt).not.toMatch(/Kapasitas|\bbuyer\b|Sales team/);
      }));

      it.each([
        ['asks two things', 'Produk apa yang ditawarkan? Berapa kapasitasnya?', 'several_questions'],
        ['asks nothing', 'Terima kasih, kami catat dulu ya penawarannya.', 'missing_question'],
      ])('sends the text as written when the model %s', (_name, llmAnswer, error) => withChecklist(on, async () => {
        const result = await harness({ ...first, llmAnswer }).service.process({ message: 'Kami mau menawarkan produk' });
        expect(result.validation.errors).toContain(error);
        expect(result.plan.auto_reply).toMatchObject({ text: 'Terima kasih. Barang apa yang ditawarkan?', generated: false });
      }));

      it('closes in its own words, with the contact the system adds', () => withChecklist(on, async () => {
        const llmAnswer = 'Terima kasih atas infonya. Pesan Anda kami teruskan ke tim terkait, dan mereka akan menghubungi Anda.';
        const { service } = harness({ classification: supplier(), session: asked, llmAnswer, extraction: { fields: { capacity: '20.000' }, buyer_cannot_answer: false, buyer_asked: false } });
        const result = await service.process({ message: '20.000', conversation_id: 'c-1', message_id: 'm-2' });
        expect(result.plan.auto_reply).toMatchObject({ generated: true, includes_pic_contact: true });
        expect(result.plan.auto_reply.text).toContain(llmAnswer);
        expect(result.plan.forward.send).toBe(true);
      }));
    });

    it('asks a whole long list, past the turns Sales allows, one question each', () => withChecklist(on, async () => {
      const { sales_intake } = policies.get('SALES_INTAKE') as { sales_intake: { limits: Record<string, number>; checklists: Record<string, unknown> } };
      sales_intake.limits.max_ask_turns = 2; sales_intake.limits.max_questions_per_message = 4;
      const fields = Array.from({ length: 8 }, (_, index) => ({ key: `q${index}`, label: `Hal ${index}`, questions: { id: `Pertanyaan ${index}?`, en: '', zh: '' } }));
      sales_intake.checklists.SUPPLIER = { ...checklist, fields };
      const known = Object.fromEntries(fields.slice(0, 7).map((field) => [field.key, 'ada']));
      const { service } = harness({ classification: supplier({ language: 'en' }), extraction: { fields: {}, buyer_cannot_answer: false, buyer_asked: false },
        session: { ...asked, intake: { ...asked.intake, fields: known, asked_turns: 7, asked_fields: {} } } });
      const result = await service.process({ message: 'ok', conversation_id: 'c-1', message_id: 'm-2' });
      // English was left empty, so the text as written is the Indonesian one.
      expect(result.plan.auto_reply).toMatchObject({ reason: 'intake_question', text: 'Baik. Pertanyaan 7?' });
      // A note to the model is never sent as it stands.
      fields[7]!.questions.id = 'jangan tanya NIK';
      expect((await service.process({ message: 'ok', conversation_id: 'c-1', message_id: 'm-3' })).plan.auto_reply.text).toBe('Baik. Could you tell us the following: Hal 7?');
    }));

    it('gives no contact when the category shares none', () => withChecklist({ auto_reply: true, include_pic_contact: false }, async () => {
      const { service } = harness({ classification: supplier(), session: asked, extraction: { fields: { capacity: '20.000' }, buyer_cannot_answer: false, buyer_asked: false } });
      const result = await service.process({ message: '20.000', conversation_id: 'c-1', message_id: 'm-2' });
      expect(result.plan.auto_reply).toMatchObject({ includes_pic_contact: false, text: 'Sudah kami teruskan.' });
    }));

    it('asks nothing of a complaint, or while its reply is switched off', async () => {
      await withChecklist(on, async () => {
        const result = await harness({ classification: supplier({ is_complaint: true }) }).service.process({ message: 'Tagihan kami belum dibayar' });
        expect(result.conversation.mode).toBe('single_shot');
        expect(result.plan.forward.send).toBe(true);
      });
      await withChecklist({ auto_reply: false, include_pic_contact: false }, async () => {
        const result = await harness({ classification: supplier() }).service.process({ message: 'Kami mau menawarkan produk' });
        expect(result.plan.auto_reply.send).toBe(false);
        expect(result.plan.forward.send).toBe(true);
      });
    });

    it('starts from nothing when a Sales intake turns to it', () => withChecklist(on, async () => {
      const { service } = harness({ classification: supplier(), session: { ...asked, intake: { ...asked.intake, category: undefined, fields: { items: 'pintu' } } } });
      const result = await service.process({ message: 'Kami juga mau menawarkan engsel', conversation_id: 'c-1', message_id: 'm-2' });
      expect(result.conversation).toMatchObject({ new_matter: true, mode: 'intake_ask', intake_state: { category: 'SUPPLIER', fields: {} } });
    }));
  });

  describe("Internal Audit's questions to a reporter (2026-12-23)", () => {
    const report = (patch: Partial<CategoryClassification> = {}) => classification({
      category: 'INTERNAL_AUDIT' as never, language: 'id', flags: ['misconduct_report'], report_type: null, product_category: null, ...patch,
    });
    const withQuestions = async (run: () => Promise<void>) => {
      const before = policies;
      policies = new Map([...policies].map(([kind, document]) => [kind, structuredClone(document)]));
      (policies.get('SALES_INTAKE') as { sales_intake: Record<string, unknown> }).sales_intake.checklists = { INTERNAL_AUDIT: AUDIT_CHECKLIST };
      const { rules } = (policies.get('EXECUTABLE') as { routing: { rules: Array<Record<string, unknown>> } }).routing;
      rules.push({ ...structuredClone(rules.find((entry) => entry.category === 'HR')!), id: 'audit', category: 'INTERNAL_AUDIT', forward: { enabled: true, pic_category: 'INTERNAL_AUDIT' } });
      try { await run(); } finally { policies = before; }
    };
    const answer = (fields: Record<string, string | null>, extra = {}) => ({ fields, buyer_cannot_answer: false, buyer_asked: false, ...extra });
    const session = (patch: Record<string, unknown> = {}) => ({ status: 'INTAKE', matter: null, last_message_at: null, conversation_id: 'c-1', intake: {
      category: 'INTERNAL_AUDIT', scope: 'short', fields: {}, asked_turns: 1, asked_fields: { reported_person: 1, reported_department: 1, incident_location: 1 },
      report_type: 'fraud', said: ['Mau lapor, ada yang mencuri kayu'],
      started_at: new Date().toISOString(), updated_at: new Date().toISOString(), handover_reason: null, handed_over_at: null, ...patch,
    } });

    it('asks one question at a time and forwards nothing yet', () => withQuestions(async () => {
      const { service } = harness({ audit: true, classification: report({ report_type: 'fraud' }), extraction: answer({}) });
      const result = await service.process({ message: 'Mau lapor, ada yang mencuri kayu' });
      expect(result.plan.auto_reply).toMatchObject({ send: true, includes_pic_contact: false, reason: 'intake_question' });
      expect(result.plan.auto_reply.text).toMatch(/Siapa yang dilaporkan\?$/);
      expect(result.plan.auto_reply.text).not.toContain('departemen');
      expect(result.plan.forward.send).toBe(false);
      expect(result.conversation.intake_state).toMatchObject({ category: 'INTERNAL_AUDIT', report_type: 'fraud', said: ['Mau lapor, ada yang mencuri kayu'] });
    }));

    describe('worded by the model, as SALES is', () => {
      beforeEach(() => { process.env.SALES_INTAKE_REPLY_MODE = 'llm'; });
      afterEach(() => { process.env.SALES_INTAKE_REPLY_MODE = 'template'; });
      const prompt = (llm: { chat: { mock: { calls: unknown[][] } } }) => (llm.chat.mock.calls[0]![0] as Array<{ content: string }>).map((part) => part.content).join('\n');
      const first = 'saya mau melaporkan dugaan suap di pembelian kayu';
      const good = 'Terima kasih sudah mempercayakan laporan soal dugaan suap di pembelian kayu ini kepada kami. Kalau Anda tahu, siapa yang dilaporkan?';

      it('asks the first question in its own words', () => withQuestions(async () => {
        const { service, llm } = harness({ audit: true, classification: report({ report_type: 'fraud' }), extraction: answer({}), llmAnswer: good });
        const result = await service.process({ message: first });
        expect(result.plan.auto_reply).toMatchObject({ text: good, generated: true, reason: 'intake_question', includes_pic_contact: false });
        expect(result.plan.forward.send).toBe(false);
        expect(prompt(llm as never)).toContain('- Siapa yang dilaporkan?');
        expect(prompt(llm as never)).not.toContain('- Dari departemen mana?');
      }));

      it.each([
        ['leaves a question out', 'Terima kasih atas laporannya. Di mana kejadiannya?', 'question_left_out'],
        ['asks twice', `${good} Di mana kejadiannya?`, 'several_questions'],
        ['promises secrecy', `Laporan Anda dirahasiakan. ${good}`, 'promises_secrecy'],
        ['asks who the sender is', `${good} Boleh tahu nama Anda?`, 'asks_for_more_information'],
        ['judges', `Suap itu tidak dapat dibenarkan. ${good}`, 'judges_accusation'],
        ['asks nothing', 'Terima kasih atas laporan Anda tentang siapa, departemen dan lokasi kejadian ini.', 'missing_question'],
      ])('sends the approved text when the model %s', (_name, llmAnswer, error) => withQuestions(async () => {
        const { service } = harness({ audit: true, classification: report({ report_type: 'fraud' }), extraction: answer({}), llmAnswer });
        const result = await service.process({ message: first });
        expect(result.validation.errors).toContain(error);
        expect(result.plan.auto_reply).toMatchObject({ generated: false });
        expect(result.plan.auto_reply.text).toMatch(/Siapa yang dilaporkan\?$/);
      }));

      it('lets a leak of confidential data be called that', () => withQuestions(async () => {
        const llmAnswer = 'Terima kasih sudah menyampaikan laporan soal penyebaran data rahasia ini. Setahu Anda, siapa yang dilaporkan?';
        const { service } = harness({ audit: true, classification: report({ report_type: 'data_leak' }), extraction: answer({}), llmAnswer });
        expect((await service.process({ message: 'Ada yang menyebarkan data rahasia' })).plan.auto_reply.generated).toBe(true);
      }));

      it('never repeats a name the reporter gave, however it was typed', () => withQuestions(async () => {
        const run = async (llmAnswer: string) => (await harness({
          audit: true, classification: report({ report_type: 'fraud' }), session: session(), extraction: answer({ reported_person: 'budi' }), llmAnswer,
        }).service.process({ message: 'budi', conversation_id: 'c-1', message_id: 'm-2' }));
        const named = await run('Baik, terima kasih. Budi dari departemen mana?');
        expect(named.validation.errors).toContain('names_reported_person');
        expect(named.plan.auto_reply.generated).toBe(false);
        expect((await run('Baik, terima kasih infonya. Beliau dari departemen mana?')).plan.auto_reply.generated).toBe(true);
      }));

      it('closes in its own words, and by the approved line when it asks again', () => withQuestions(async () => {
        const run = async (llmAnswer: string) => (await harness({
          audit: true, classification: report({ report_type: 'fraud' }), session: session(),
          extraction: answer({ reported_person: 'Pak X', reported_department: 'Sales', incident_location: 'gudang 2' }), llmAnswer,
        }).service.process({ message: 'Pak X, bagian Sales, di gudang 2', conversation_id: 'c-1', message_id: 'm-2' })).plan;
        const closing = 'Terima kasih atas informasinya. Laporan Anda sudah kami terima dan akan ditangani, dan tim terkait akan menghubungi Anda untuk informasi lebih lanjut.';
        expect(await run(closing)).toMatchObject({ auto_reply: { text: closing, generated: true, includes_pic_contact: false }, forward: { send: true } });
        expect(await run(`${closing} Ada bukti?`)).toMatchObject({ auto_reply: { text: AUDIT_CHECKLIST.messages.handover.id, generated: false }, forward: { send: true } });
      }));

      it('answers a question of the reporter without a dangling line, also when the model fails', () => withQuestions(async () => {
        const failing = harness({
          audit: true, classification: report({ report_type: 'fraud' }), session: session(), extraction: answer({}, { buyer_asked: true }), llmFails: true,
        });
        const result = await failing.service.process({ message: 'Apakah aman kalau saya lapor?', conversation_id: 'c-1', message_id: 'm-2' });
        expect(result.plan.auto_reply).toMatchObject({ reason: 'intake_acknowledge', text: 'Baik, pertanyaan Anda kami catat. Tim terkait akan menjelaskannya saat menghubungi Anda.' });
        expect(result.plan.auto_reply).toMatchObject({ send: true, generated: false });
        expect(result.plan.auto_reply.text).not.toMatch(/:$/);
      }));
    });

    it('reads an answer as part of the report, whatever it looks like, and hands it to the confidential desk', () => withQuestions(async () => {
      for (const read of [
        classification({ category: 'SALES', confidence: 'high', flags: [] }), classification({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low', flags: [] }), report({ report_type: 'fraud' }),
      ]) {
        const { service } = harness({ audit: true, classification: read, session: session(), extraction: answer({ reported_person: 'Pak X', reported_department: 'Sales', incident_location: 'gudang 2' }) });
        const result = await service.process({ message: 'Pak X, bagian Sales, di gudang 2', conversation_id: 'c-1', message_id: 'm-2' });
        expect(result.classification).toMatchObject({ category: 'INTERNAL_AUDIT', flags: ['misconduct_report'] });
        expect(result.route.routing_key).toBe('INTERNAL_AUDIT_MISCONDUCT');
        expect(result.plan.auto_reply).toMatchObject({ includes_pic_contact: false, text: AUDIT_CHECKLIST.messages.handover.id });
        expect(result.plan.forward).toMatchObject({ send: true });
        expect(result.plan.forward.summary).toContain('- Departemen: Sales');
        // The forward quotes the last message only, so what was reported travels here.
        expect(result.plan.forward.summary).toContain('"Mau lapor, ada yang mencuri kayu"');
        expect(result.conversation).toMatchObject({ mode: 'handover', new_matter: false, handover_reason: 'complete' });
      }
    }));

    it('hands over at once to somebody who cannot say, asks for a person, or threatens', () => withQuestions(async () => {
      const unsure = harness({ audit: true, classification: report(), session: session(), extraction: answer({}, { buyer_cannot_answer: true }) });
      expect((await unsure.service.process({ message: 'Saya takut', conversation_id: 'c-1', message_id: 'm-2' })).plan.forward.send).toBe(true);
      for (const flag of ['human_requested', 'legal_threat_or_abuse'] as const) {
        const first = harness({ audit: true, classification: report({ flags: ['misconduct_report', flag] }) });
        expect((await first.service.process({ message: 'Saya mau bicara' })).plan.forward.send).toBe(true);
        const later = harness({ audit: true, classification: report({ flags: [flag] }), session: session(), extraction: answer({}) });
        expect((await later.service.process({ message: 'Saya mau bicara', conversation_id: 'c-1', message_id: 'm-2' })).plan.forward.send).toBe(true);
      }
    }));

    it('gives HR a report that turns out to be harassment, and keeps one that was fraud', () => withQuestions(async () => {
      const all = answer({ reported_person: 'Pak X', reported_department: 'Produksi', incident_location: 'kantin' });
      const run = async (known: string | null) => (await harness({ audit: true, classification: report({ report_type: 'conduct' }), session: session({ report_type: known }), extraction: all })
        .service.process({ message: 'Dia melecehkan saya', conversation_id: 'c-1', message_id: 'm-2' }));
      const hr = await run(null);
      expect(hr.classification.category).toBe('HR');
      expect(hr.route).toMatchObject({ category: 'HR', routing_key: 'HR_MISCONDUCT' });
      expect(hr.plan.auto_reply.includes_pic_contact).toBe(false);
      expect((await run('fraud')).route.routing_key).toBe('INTERNAL_AUDIT_MISCONDUCT');
    }));

    it('keeps harassment with Internal Audit when the person reported works in HR', () => withQuestions(async () => {
      const run = async (department: string, reports_hr: boolean, earlier = false) => (await harness({
        audit: true, classification: report({ report_type: 'conduct', reports_hr }), session: session({ report_type: null, ...(earlier ? { reports_hr: true } : {}) }),
        extraction: answer({ reported_person: 'Bu X', reported_department: department, incident_location: 'kantor' }),
      }).service.process({ message: 'Dia melecehkan saya', conversation_id: 'c-1', message_id: 'm-2' })).route.routing_key;
      expect(await run('bagian HRD', false)).toBe('INTERNAL_AUDIT_MISCONDUCT');
      expect(await run('kantor pusat', true)).toBe('INTERNAL_AUDIT_MISCONDUCT');
      expect(await run('kantor pusat', false, true)).toBe('INTERNAL_AUDIT_MISCONDUCT');
      expect(await run('Produksi', false)).toBe('HR_MISCONDUCT');
    }));

    it('asks nothing of an ordinary question to Internal Audit, or of a report that is HR\'s', () => withQuestions(async () => {
      for (const read of [report({ flags: [] }), report({ category: 'HR', report_type: 'conduct' })]) {
        const result = await harness({ audit: true, classification: read }).service.process({ message: 'Kapan audit berikutnya?' });
        expect(result.conversation.mode).toBe('single_shot');
        expect(result.plan.forward.send).toBe(true);
      }
    }));

    it('waits one hour for an answer, not six', () => {
      const { intake } = harness({ audit: true }) as never as { intake?: SalesIntakeService };
      const service = intake ?? new SalesIntakeService({} as never);
      const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
      const state = (category: string, minutes: number) => ({ ...session().intake, category, started_at: at(minutes), updated_at: at(minutes) }) as never;
      expect(service.expired(state('INTERNAL_AUDIT', 61))).toBe('idle_timeout');
      expect(service.expired(state('INTERNAL_AUDIT', 59))).toBeNull();
      expect(service.expired(state('SUPPLIER', 61))).toBeNull();
    });
  });

  describe('a bare salutation', () => {
    const greeting = () => classification({ category: 'OTHERS', others_reason: 'greeting', confidence: 'low', needs_manual_review: true });

    it('is greeted back with the policy wording, and not forwarded', async () => {
      const { service, llm } = harness({ classification: greeting() });
      const result = await service.process({ message: 'Halo kak', conversation_id: 'c-1' });

      expect(result.plan.auto_reply).toMatchObject({ send: true, reason: 'others_salutation', includes_pic_contact: false });
      expect(result.plan.auto_reply.text).toBe('Halo, terima kasih sudah menghubungi Integra Group. Ada yang bisa kami bantu?');
      // The greeting reply and the forward are separate decisions (2026-10-20).
      expect(result.plan.forward).toMatchObject({ send: false, reason: 'others_reason_not_forwarded' });
      expect(llm.chat).not.toHaveBeenCalled();
    });

    it.each(['selamat pagi, apa benar ini dengan PT Integra Indocabinet?', 'dgn integra group?'])('greets back "%s"', async (message) => {
      const { service } = harness({ classification: greeting() });
      const result = await service.process({ message, conversation_id: 'c-1' });
      expect(result.plan.auto_reply).toMatchObject({ send: true, reason: 'others_salutation' });
    });

    it('answers a question that was filed as a greeting', async () => {
      const { service } = harness({ classification: greeting() });
      const result = await service.process({ message: 'Izin bertanya, ada nomor telepon lokal yang bisa dihubungi kak?', conversation_id: 'c-1' });
      expect(result.plan.auto_reply.send).toBe(true);
      expect(result.classification.others_reason).toBe('unclear');
    });

    it('answers in the language of the greeting', async () => {
      const { service } = harness({ classification: { ...greeting(), language: 'en' } });
      const result = await service.process({ message: 'Good morning', conversation_id: 'c-1' });
      expect(result.plan.auto_reply.text).toBe('Hello, thank you for contacting Integra Group. How can we help you?');
    });

    it.each(['Terima kasih', 'oke siap', 'Thanks'])('leaves "%s" unanswered: it is an acknowledgement, not a greeting', async (message) => {
      const { service } = harness({ classification: greeting() });
      const result = await service.process({ message, conversation_id: 'c-1' });
      expect(result.plan.auto_reply.send).toBe(false);
      expect(result.plan.forward.send).toBe(false);
    });

    it('stays silent when the policy switches the reply off', async () => {
      const { service } = harness({ classification: greeting() });
      const original = policies.get('EXECUTABLE') as { routing: Record<string, unknown> };
      policies.set('EXECUTABLE', { ...original, routing: { ...original.routing, salutation_reply: false } });
      try {
        const result = await service.process({ message: 'Halo', conversation_id: 'c-1' });
        expect(result.plan.auto_reply.send).toBe(false);
      } finally {
        policies.set('EXECUTABLE', original);
      }
    });
  });

  describe('a follow-up after the PIC contact was sent', () => {
    const closed = (hoursAgo = 1, patch: Record<string, unknown> = {}, status = 'CONTACT_SENT') => ({
      status, intake: null,
      matter: {
        category: 'SALES', routing_key: 'SALES_DOORS', pic_id: 'pic-1', pic_name: 'Budi Sales',
        handed_over_at: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(), contact_closed: true, language: 'en', ...patch,
      },
    });

    it('answers a new detail and forwards it to the same PIC, without the contact, an alert or an intake', async () => {
      const { service } = harness({ classification: classification({ category: 'SALES' }), session: closed() });
      const result = await service.process({ message: 'Oh ya, jadi 500 unit ya', conversation_id: 'c-1' });

      expect(result.conversation).toMatchObject({ mode: 'redirect', new_matter: false, label_source: 'conversation' });
      expect(result.conversation.alert).toBeUndefined();
      expect(result.plan.auto_reply).toMatchObject({ send: true, includes_pic_contact: false });
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-1', reason: 'quiet_follow_up' });
    });

    it('files "baik pak" whatever the model made of it, and says "received" once to a series', async () => {
      const ack = await harness({ classification: classification({ category: 'SALES' }), session: closed() }).service.process({ message: 'Baik Pak/Bu', conversation_id: 'c-1' });
      expect(ack.plan).toMatchObject({ auto_reply: { send: false, reason: 'closed_follow_up_silent' }, forward: { send: false } });

      const earlier = { turns: [{ inbound_message_id: 'm-1', category: 'SALES', others_reason: null, label_source: 'conversation', text: '[document]', at: new Date(Date.now() - 60_000) }], replies: [] };
      const series = await harness({ classification: classification({ category: 'SALES' }), session: closed(), earlier }).service.process({ message: '[document]', conversation_id: 'c-1' });
      expect(series.plan).toMatchObject({ auto_reply: { send: false, reason: 'closed_follow_up_acknowledged' }, forward: { send: true, pic_id: 'pic-1' } });
    });

    describe('the answers end', () => {
      const turn = (minutes: number, answered = true) => ({
        inbound_message_id: `m-${minutes}`, category: 'SALES', others_reason: null, label_source: 'conversation', text: 'kok lama ya?',
        at: new Date(Date.now() - minutes * 60_000), answered,
      });
      const ask = (message: string, turns: unknown[], replies: string[] = [], session = closed(), flags: string[] = ['repeated_chasing']) => harness({
        classification: classification({ category: 'SALES', flags: flags as never }), session, earlier: { turns: turns as never, replies },
      }).service.process({ message, conversation_id: 'c-1' });

      it('gives the contact with the second answer, then stays silent while the PIC and the alert still get every message', async () => {
        expect((await ask('Apakah bisa dikirim ke Bali?', [turn(9)], [], closed(), [])).plan.auto_reply).toMatchObject({ send: true, includes_pic_contact: true });
        const third = await ask('Belum ada yang menghubungi saya', [turn(9), turn(5)]);
        expect(third.plan).toMatchObject({ auto_reply: { send: false, reason: 'closed_follow_up_limit' }, forward: { send: true, pic_id: 'pic-1' } });
        expect(third.conversation.alert).toBe('not_contacted');
      });

      it('still gives the contact to who asks for it, unless it was just given', async () => {
        const turns = [turn(9), turn(5)];
        expect((await ask('ada nomor yang bisa dihubungi?', turns, ['a', 'b'])).plan.auto_reply).toMatchObject({ send: true, includes_pic_contact: true });
        expect((await ask('ada nomor yang bisa dihubungi?', turns, ['a', 'Kontak PIC kami: Budi Sales'])).plan.auto_reply.send).toBe(false);
      });

      it('does not count silent turns, or answers from before a person handed the chat back', async () => {
        expect((await ask('kok lama ya?', [turn(9, false), turn(5, false)])).plan.auto_reply.send).toBe(true);
        const released = { by_admin_id: 'a', by_email: 'a@example.test', by_name: 'Sari', at: new Date(Date.now() - 60_000).toISOString() };
        expect((await ask('kok lama ya?', [turn(9), turn(5)], [], { ...closed(), released } as never)).plan.auto_reply.send).toBe(true);
      });

      it('ends a chase in a matter a PIC holds too', async () => {
        const held = closed(1, { contact_closed: undefined }, 'HANDED_OVER');
        expect((await ask('Belum ada yang menghubungi saya', [turn(9)], [], held)).plan.auto_reply.send).toBe(true);
        expect((await ask('Belum ada yang menghubungi saya', [turn(9), turn(5)], [], held)).plan).toMatchObject({ auto_reply: { send: false }, forward: { send: true } });
      });

      it('never sends the opening template or an earlier reply again', async () => {
        const text = 'Terima kasih, pesan Anda kami teruskan ke tim terkait dan mereka akan menghubungi Anda langsung.';
        expect((await ask('kok lama ya?', [], [text])).plan.auto_reply).toMatchObject({ send: true, text: 'Baik, pesan ini sudah kami catat untuk tim terkait.' });
      });

      it('greets "halo" twice in one conversation', async () => {
        const greet = (replies: string[]) => harness({ classification: classification({ category: 'OTHERS', others_reason: 'greeting' }), earlier: { turns: [], replies } })
          .service.process({ message: 'halo', conversation_id: 'c-1' });
        const text = (await greet([])).plan.auto_reply.text!;
        expect((await greet([text])).plan.auto_reply.send).toBe(true);
        expect((await greet([text, text])).plan.auto_reply).toMatchObject({ send: false, reason: 'greeted_enough' });
      });
    });

    it('says nothing and forwards nothing after a thank-you, and starts no intake', async () => {
      const { service, llm } = harness({ classification: classification({ category: 'OTHERS', others_reason: 'greeting' }), session: closed() });
      const result = await service.process({ message: 'Baik, terima kasih', conversation_id: 'c-1' });

      expect(result.conversation).toMatchObject({ mode: 'redirect', new_matter: false });
      expect(result.plan.auto_reply).toMatchObject({ send: false, text: null, includes_pic_contact: false, reason: 'closed_follow_up_silent' });
      expect(result.plan.forward).toMatchObject({ send: false, reason: 'closed_after_contact' });
      expect(llm.chat).not.toHaveBeenCalled();
      expect(llm.structuredChat).not.toHaveBeenCalled();
    });

    it('reads the message and files it under the conversation\'s category', async () => {
      const { service, classifier } = harness({
        classification: classification({ category: 'OTHERS', others_reason: 'greeting', confidence: 'low', needs_manual_review: true }),
        session: closed(),
      });
      const result = await service.process({ message: 'baik pak', conversation_id: 'c-1' });

      expect(classifier.classifyMessage).toHaveBeenCalledTimes(1);
      expect(result.conversation).toMatchObject({ label_source: 'conversation' });
      expect(result.conversation.alert).toBeUndefined();
      expect(result.classification).toMatchObject({ category: 'SALES', needs_manual_review: false, others_reason: null, flags: [] });
      expect(result.route).toMatchObject({ routing_key: 'SALES_DOORS', pic: null });
    });

    it('answers a complaint without repeating the contact, forwards it to the same PIC and raises an alert', async () => {
      const { service, llm } = harness({ classification: classification({ category: 'SALES', is_complaint: true }), session: closed(20) });
      const result = await service.process({ message: 'Barang saya rusak dan tidak ada yang balas', conversation_id: 'c-1' });

      expect(result.conversation).toMatchObject({ mode: 'redirect', new_matter: false, label_source: 'conversation', alert: 'quiet_complaint' });
      expect(result.plan.auto_reply).toMatchObject({ send: true, includes_pic_contact: false });
      expect(result.plan.auto_reply.text).not.toMatch(/\d{8}/);
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-1', pic_name: 'Budi Sales' });
      expect(result.route.routing_key).toBe('SALES_DOORS');
      const system = (llm.chat.mock.calls[0]![0] as Array<{ content: string }>)[0]!.content;
      expect(system).toContain('was given the contact');
      expect(system).toContain('COMPLAINT:');
    });

    it('treats a chase the classifier could not place as urgent too', async () => {
      const { service } = harness({
        classification: classification({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low', flags: ['repeated_chasing'] }), session: closed(),
      });
      const result = await service.process({ message: 'halo?? kok didiamkan', conversation_id: 'c-1' });
      expect(result.classification.category).toBe('SALES');
      expect(result.plan.auto_reply.send).toBe(true);
      expect(result.plan.forward.send).toBe(true);
      expect(result.conversation.alert).toBe('not_contacted');
    });

    it('forwards what the classifier could not read, without answering it', async () => {
      const { service, llm } = harness({
        classification: { ...classification({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low' }), classification_failed: true } as never,
        session: closed(),
      });
      const result = await service.process({ message: 'Barang saya rusak', conversation_id: 'c-1' });
      expect(result.plan.auto_reply).toMatchObject({ send: false, reason: 'closed_follow_up_unread' });
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-1' });
      expect(result.conversation.alert).toBe('quiet_unread');
      expect(llm.chat).not.toHaveBeenCalled();
    });

    it('sends a report of misconduct to its own desk in a conversation of its own, without the alert', async () => {
      const { service } = harness({ classification: classification({ category: 'HR', flags: ['misconduct_report'] }), session: closed() });
      const result = await service.process({ message: 'Sales Anda minta uang ke rekening pribadi', conversation_id: 'c-1' });
      expect(result.conversation.new_matter).toBe(true);
      expect(result.conversation.alert).toBeUndefined();
      expect(result.route.routing_key).toBe('HR_MISCONDUCT');
      expect(result.plan.auto_reply.includes_pic_contact).toBe(false);
    });

    it('stays silent even for a greeting, which is otherwise greeted back', async () => {
      const { service } = harness({
        classification: classification({ category: 'OTHERS', others_reason: 'greeting', confidence: 'low' }),
        session: closed(),
      });
      const result = await service.process({ message: 'Halo', conversation_id: 'c-1' });
      expect(result.plan.auto_reply).toMatchObject({ send: false, reason: 'closed_follow_up_silent' });
      expect(result.plan.forward.send).toBe(false);
    });

    it('answers and forwards a clearly different subject as a conversation of its own', async () => {
      const { service } = harness({ classification: classification({ category: 'JOB' }), llmAnswer: JOB_REPLY, session: closed(23) });
      const result = await service.process({ message: 'Apakah ada lowongan admin?', conversation_id: 'c-1' });
      expect(result.conversation).toMatchObject({ mode: 'single_shot', new_matter: true });
      expect(result.plan.auto_reply.send).toBe(true);
      expect(result.plan.forward.send).toBe(true);
      expect(result.route.category).toBe('JOB');
    });

    it('treats a message in a conversation the sweeper has closed as a new enquiry', async () => {
      const { service, classifier } = harness({ classification: classification({ category: 'SALES' }), session: closed(30, {}, 'CLOSED') });
      const result = await service.process({ message: 'Butuh pintu lagi 50 unit', conversation_id: 'c-1' });
      expect(result.conversation.mode).not.toBe('redirect');
      expect(classifier.classifyMessage).toHaveBeenCalled();
    });

    it('is not quiet once the conversation was closed by hand', async () => {
      const { service } = harness({ classification: classification({ category: 'SALES' }), session: closed(1, {}, 'CLOSED') });
      const result = await service.process({ message: 'Butuh pintu 50 unit', conversation_id: 'c-1' });
      expect(result.conversation.mode).not.toBe('redirect');
    });

    it('files in Indonesian when the matter predates the recorded language', async () => {
      const { service } = harness({ classification: classification({ category: 'SALES' }), session: closed(1, { language: undefined }) });
      const result = await service.process({ message: 'ok', conversation_id: 'c-1' });
      expect(result.classification.language).toBe('id');
    });
  });

  describe('a conversation an admin took over', () => {
    const takenOver = (patch: Record<string, unknown> = {}) => ({
      status: 'TAKEN_OVER', intake: null, matter: null,
      takeover: { by_admin_id: 'admin-1', by_email: 'agent@example.test', by_name: 'Sari', at: new Date().toISOString() },
      ...patch,
    });

    it('classifies the message but replies to nothing, forwards nothing and asks nothing', async () => {
      const { service, classifier, llm } = harness({ classification: classification({ category: 'SALES' }), session: takenOver() });
      const result = await service.process({ message: 'Ada meja kantor 20 unit?', conversation_id: 'c-1' });

      expect(classifier.classifyMessage).toHaveBeenCalledOnce();
      expect(result.classification.category).toBe('SALES');
      expect(result.conversation).toMatchObject({ mode: 'taken_over', new_matter: false, label_source: 'classifier' });
      expect(result.plan.auto_reply).toMatchObject({ send: false, text: null, includes_pic_contact: false, reason: 'taken_over' });
      expect(result.plan.forward).toMatchObject({ send: false, pic_id: null, reason: 'taken_over' });
      expect(result.route.pic).toBeNull();
      // No intake question, no generated reply.
      expect(llm.chat).not.toHaveBeenCalled();
      expect(llm.structuredChat).not.toHaveBeenCalled();
    });

    it('does not greet a bare salutation back', async () => {
      const { service } = harness({
        classification: classification({ category: 'OTHERS', others_reason: 'greeting', confidence: 'high' }),
        session: takenOver(),
      });
      const result = await service.process({ message: 'Halo', conversation_id: 'c-1' });
      expect(result.plan.auto_reply).toMatchObject({ send: false, reason: 'taken_over' });
      expect(result.plan.forward.send).toBe(false);
    });

    it('does not split off a new matter when the subject changes', async () => {
      // Taken over from a handed-over Sales conversation; the customer now asks about a job.
      const { service } = harness({
        classification: classification({ category: 'JOB' }), llmAnswer: JOB_REPLY,
        session: takenOver({ matter: { category: 'SALES', routing_key: 'SALES', pic_id: 'pic-1', pic_name: 'Budi', handed_over_at: new Date().toISOString() } }),
      });
      const result = await service.process({ message: 'Apakah ada lowongan admin?', conversation_id: 'c-1' });
      expect(result.conversation).toMatchObject({ mode: 'taken_over', new_matter: false });
      expect(result.classification.category).toBe('JOB');
      expect(result.plan.auto_reply.send).toBe(false);
      expect(result.plan.forward.send).toBe(false);
    });

    it('keeps the stopped intake on the record without continuing it', async () => {
      const intake = { scope: 'short', fields: { items: 'lemari' }, asked_turns: 2, started_at: 'x', updated_at: 'y' };
      const { service, llm } = harness({ classification: classification({ category: 'SALES' }), session: takenOver({ intake }) });
      const result = await service.process({ message: '50 unit', conversation_id: 'c-1' });
      expect(result.conversation.intake_state).toEqual(intake);
      expect(llm.structuredChat).not.toHaveBeenCalled();
    });
  });

  describe('unresolvable PIC', () => {
    it('still asks for the forward, naming why no PIC was chosen, instead of skipping it', async () => {
      // Intake off: while an intake is running there is deliberately nothing to forward yet.
      const { service } = harness({ picMissing: true, intake: false });
      const result = await service.process({ message: 'Ada meja?' });
      // The channel layer widens to General PIC; skipping here would drop the message silently.
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: null, reason: 'no_active_pic' });
      expect(result.plan.auto_reply.send).toBe(true);
    });
  });
  describe('a message nobody could place (2026-10-30)', () => {
    const unclear = (patch: Partial<CategoryClassification> = {}) =>
      classification({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low', needs_manual_review: true, ...patch });
    const active = { status: 'AI_ACTIVE', intake: null, matter: null };
    let minute = 0;
    const turn = (others_reason: string | null, text: string, category = 'OTHERS') => {
      minute += 1;
      return { inbound_message_id: `m-${minute}`, category, others_reason, label_source: 'classifier', text, at: new Date(Date.UTC(2026, 9, 30, 12, minute)).toISOString() };
    };
    // The case of 2026-10-30, as the session service reads it before each turn.
    const greeting = turn('greeting', 'Malam 🙏🏻');
    const first = turn('unclear', 'Mohon info untuk keberadaan alat berat yang di jual apa benar di jalan betro dan milik integra grup');
    const second = turn('unclear', 'Ingin mengetahui lokasi purna jual alat berat milik integra grup');
    const QUESTION_1 = 'Terima kasih sudah menghubungi Integra Group. Apakah Anda sedang mencari alat berat untuk dibeli, atau ada keperluan lain terkait alat berat tersebut?';
    const QUESTION_2 = 'Baik. Boleh kami tahu apakah Anda ingin membeli, menjual, atau menanyakan layanan purna jual alat berat?';

    const withRouting = async (patch: Record<string, unknown>, run: () => Promise<void>) => {
      const original = policies.get('EXECUTABLE') as { routing: Record<string, unknown> };
      policies.set('EXECUTABLE', { ...original, routing: { ...original.routing, ...patch } });
      try { await run(); } finally { policies.set('EXECUTABLE', original); }
    };
    const withOthersMessages = async (patch: Record<string, unknown>, run: () => Promise<void>) => {
      const original = policies.get('RESPONSE_POLICY') as { response_policy: { others_messages: Record<string, unknown> } };
      const others = { ...original.response_policy.others_messages, ...patch };
      for (const [key, value] of Object.entries(patch)) if (value === undefined) delete others[key];
      policies.set('RESPONSE_POLICY', { ...original, response_policy: { ...original.response_policy, others_messages: others } });
      try { await run(); } finally { policies.set('RESPONSE_POLICY', original); }
    };

    it('asks the first question in the model\'s words, recorded under its own purpose, and keeps it from the PIC', async () => {
      const { service, llm, sessions } = harness({ classification: unclear(), session: active, llmAnswer: QUESTION_1, earlier: { turns: [greeting], replies: ['Halo, terima kasih sudah menghubungi Integra Group. Ada yang bisa kami bantu?'] } });
      const result = await service.process({ message: first.text, conversation_id: 'c-1', message_id: 'inbound-2' });

      expect(sessions.earlierTurns).toHaveBeenCalledWith('c-1', 'inbound-2');
      expect(result.plan.auto_reply).toMatchObject({ send: true, text: QUESTION_1, reason: 'others_unclear', generated: true, includes_pic_contact: false });
      expect(result.plan.forward).toMatchObject({ send: false, reason: 'others_reason_not_forwarded' });
      expect(result.conversation).toMatchObject({ mode: 'single_shot', new_matter: false });
      expect(result.conversation.escalation).toBeUndefined();
      expect(llm.chat).toHaveBeenCalledTimes(1);
      const [messages, options] = llm.chat.mock.calls[0]! as [Array<{ role: string; content: string }>, { purpose: string; max_tokens: number }];
      expect(options).toMatchObject({ purpose: 'unclear_reply' });
      expect(options.max_tokens).toBeLessThanOrEqual(400);
      const system = messages.find((m) => m.role === 'system')!.content;
      const user = messages.find((m) => m.role === 'user')!.content;
      expect(system).toContain('End with exactly one question');
      expect(system).toContain('Never confirm or deny that Integra sells, owns, has, provides');
      expect(system).toContain('Never name a team, a department, a person, a PIC or any contact');
      expect(system).toContain('Never ask for personal data');
      expect(system).toContain('Never mention a price, a cost, a location');
      expect(system).toContain('Bahasa Indonesia');
      expect(user).toContain(first.text);
      expect(user).toContain('Halo, terima kasih sudah menghubungi Integra Group');
    });

    it('asks the second question from another angle, never the first one again', async () => {
      const { service, llm } = harness({ classification: unclear(), session: active, llmAnswer: QUESTION_2, earlier: { turns: [greeting, first], replies: [QUESTION_1] } });
      const result = await service.process({ message: second.text, conversation_id: 'c-1', message_id: 'inbound-3' });
      expect(result.plan.auto_reply).toMatchObject({ text: QUESTION_2, generated: true });
      const user = (llm.chat.mock.calls[0]![0] as Array<{ role: string; content: string }>).find((m) => m.role === 'user')!.content;
      expect(user).toContain('DIFFERENT ANGLE');
      expect(user).toContain(QUESTION_1);
      expect(result.plan.forward.send).toBe(false);
    });

    it.each([
      ['no question at all', 'Terima kasih, pesan Anda sudah kami terima.', 'missing_question'],
      ['two questions', 'Apakah Anda ingin membeli? Atau menjual?', 'more_than_one_question'],
      ['a phone number', 'Silakan hubungi 0812 3456 7890, apa kebutuhan Anda?', 'contains_phone_number'],
      ['an email address', 'Boleh kirim ke info@integra.co.id, apa kebutuhan Anda?', 'contains_email'],
      ['a link', 'Lihat www.integragroup.co.id, apa yang Anda cari?', 'contains_url'],
      ['a request to resend', 'Mohon kirim ulang pesan Anda, apa kebutuhannya?', 'asks_sender_to_resend'],
      ['a request to clarify', 'Boleh diperjelas, apakah Anda ingin membeli alat berat?', 'calls_message_unclear'],
      ['a request to tell it again', 'Boleh diceritakan kembali maksudnya, apakah untuk membeli produk?', 'calls_message_unclear'],
      ['three sentences', 'Terima kasih. Kami membaca pesan Anda. Apa yang Anda butuhkan?', 'too_many_sentences'],
    ])('falls back to the policy variant when the model writes %s', async (_label, answer, error) => {
      const { service } = harness({ classification: unclear(), session: active, llmAnswer: answer });
      const result = await service.process({ message: 'Tim lelang alat berat', conversation_id: 'c-1', message_id: 'inbound-2' });
      const variants = (policies.get('RESPONSE_POLICY') as { response_policy: { others_messages: { unclear: { id: string[] } } } }).response_policy.others_messages.unclear.id;
      expect(result.plan.auto_reply).toMatchObject({ send: true, text: variants[0], generated: false, reason: 'others_unclear' });
      expect(result.validation.valid).toBe(false);
      expect(result.validation.errors).toContain(error);
    });

    it('rejects a question that names a PIC', async () => {
      const { service } = harness({ classification: unclear(), session: active, llmAnswer: 'Apakah Anda ingin dihubungkan dengan Bu Sari Wulandari?', picNames: ['Sari Wulandari'] });
      const result = await service.process({ message: 'kak', conversation_id: 'c-1', message_id: 'inbound-2' });
      expect(result.validation.errors).toContain('names_a_pic');
      expect(result.plan.auto_reply.generated).toBe(false);
    });

    it('never sends a generated question identical to one already sent; the fallback is the next unsent variant', async () => {
      const { service } = harness({ classification: unclear(), session: active, llmAnswer: QUESTION_1, earlier: { turns: [first], replies: [QUESTION_1] } });
      const result = await service.process({ message: second.text, conversation_id: 'c-1', message_id: 'inbound-3' });
      const variants = (policies.get('RESPONSE_POLICY') as { response_policy: { others_messages: { unclear: { id: string[] } } } }).response_policy.others_messages.unclear.id;
      expect(result.validation.errors).toContain('repeats_earlier_reply');
      expect(result.plan.auto_reply.text).toBe(variants[1]);
      expect(result.plan.auto_reply.text).not.toBe(QUESTION_1);
    });

    it('skips a template variant that already went out', async () => {
      const variants = (policies.get('RESPONSE_POLICY') as { response_policy: { others_messages: { unclear: { id: string[] } } } }).response_policy.others_messages.unclear.id;
      const { service } = harness({ classification: unclear(), session: active, llmFails: true, earlier: { turns: [first], replies: [variants[1]!] } });
      const result = await service.process({ message: second.text, conversation_id: 'c-1', message_id: 'inbound-3' });
      expect(result.plan.auto_reply.text).toBe(variants[2]);
    });

    it('sends the template when the model is unavailable', async () => {
      const { service } = harness({ classification: unclear(), session: active, llmFails: true });
      const result = await service.process({ message: 'kak', conversation_id: 'c-1', message_id: 'inbound-2' });
      expect(result.plan.auto_reply).toMatchObject({ send: true, generated: false });
      expect(result.validation.errors).toEqual(['generation_failed']);
    });

    it('calls no model at all with reply_mode template', async () => {
      await withRouting({ unclear_follow_up: { max_asks: 2, reply_mode: 'template' } }, async () => {
        const { service, llm } = harness({ classification: unclear(), session: active, earlier: { turns: [first], replies: [] } });
        const result = await service.process({ message: second.text, conversation_id: 'c-1', message_id: 'inbound-3' });
        expect(llm.chat).not.toHaveBeenCalled();
        const variants = (policies.get('RESPONSE_POLICY') as { response_policy: { others_messages: { unclear: { id: string[] } } } }).response_policy.others_messages.unclear.id;
        expect(result.plan.auto_reply).toMatchObject({ text: variants[1], generated: false });
        expect(result.validation.valid).toBe(true);
      });
    });

    it('hands the third unclear turn to the General PIC with the earlier messages, reason unclear_escalated', async () => {
      const { service, llm } = harness({ classification: unclear(), session: active, earlier: { turns: [greeting, first, second], replies: [QUESTION_1, QUESTION_2] } });
      const result = await service.process({ message: 'Tim lelang alat berat', conversation_id: 'c-1', message_id: 'inbound-4' });

      // Words from the policy, no model: there is nothing left to ask.
      expect(llm.chat).not.toHaveBeenCalled();
      const handover = (policies.get('RESPONSE_POLICY') as { response_policy: { others_messages: { unclear_handover: { id: string[] } } } }).response_policy.others_messages.unclear_handover.id;
      expect(result.plan.auto_reply).toMatchObject({ send: true, text: handover[0], reason: 'others_unclear_handover', includes_pic_contact: false });
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-others', pic_name: 'OTHERS PIC', reason: 'unclear_escalated' });
      expect(result.plan.forward.summary).toContain('setelah 2 pertanyaan klarifikasi');
      expect(result.plan.forward.summary).toContain(first.text);
      expect(result.plan.forward.summary).toContain(second.text);
      expect(result.plan.forward.summary).toContain('Tim lelang alat berat');
      expect(result.route.pic?.id).toBe('pic-others');
      expect(result.conversation).toMatchObject({ mode: 'single_shot', new_matter: false, escalation: { reason: 'unclear_escalated', asked: 2 } });
    });

    describe('a turn the routing forwards anyway (F1)', () => {
      const handoverVariants = () => (policies.get('RESPONSE_POLICY') as { response_policy: { others_messages: { unclear_handover: { id: string[] } } } }).response_policy.others_messages.unclear_handover.id;

      it('on turn 1: tells the customer it went to the team, keeps the routing forward, calls no model', async () => {
        const { service, llm } = harness({ classification: unclear({ flags: ['human_requested'] }), session: active, earlier: { turns: [greeting], replies: [] } });
        const result = await service.process({ message: 'pokoknya saya butuh nomor orang dalam, urgent', conversation_id: 'c-1', message_id: 'inbound-2' });
        expect(llm.chat).not.toHaveBeenCalled();
        expect(result.plan.auto_reply).toMatchObject({ send: true, text: handoverVariants()[0], reason: 'others_unclear_handover' });
        expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-others' });
        // The routing's own forward, not an escalation.
        expect(result.plan.forward.reason).toBeUndefined();
        expect(result.conversation.escalation).toBeUndefined();
      });

      it('on turn 2: the same, never a handover line already sent', async () => {
        const { service, llm } = harness({
          classification: unclear({ flags: ['human_requested'] }), session: active,
          earlier: { turns: [first], replies: [QUESTION_1, handoverVariants()[0]!] },
        });
        const result = await service.process({ message: 'pokoknya saya butuh nomor orang dalam, urgent', conversation_id: 'c-1', message_id: 'inbound-3' });
        expect(llm.chat).not.toHaveBeenCalled();
        expect(result.plan.auto_reply).toMatchObject({ text: handoverVariants()[1], reason: 'others_unclear_handover' });
        expect(result.plan.forward.send).toBe(true);
      });

      it.each([
        ['a complaint', { is_complaint: true }],
        ['a business guess the classifier was unsure of', { low_confidence_guess: 'SALES' }],
      ] as const)('treats %s the same way', async (_label, patch) => {
        const { service, llm } = harness({ classification: { ...unclear(), ...patch } as CategoryClassification, session: active });
        const result = await service.process({ message: 'kak', conversation_id: 'c-1', message_id: 'inbound-2' });
        expect(llm.chat).not.toHaveBeenCalled();
        expect(result.plan.auto_reply.reason).toBe('others_unclear_handover');
        expect(result.plan.forward.send).toBe(true);
      });

      it('leaves the escalation turn as it was', async () => {
        const { service } = harness({ classification: unclear({ flags: ['human_requested'] }), session: active, earlier: { turns: [first, second], replies: [QUESTION_1, QUESTION_2] } });
        const result = await service.process({ message: 'Tim lelang alat berat', conversation_id: 'c-1', message_id: 'inbound-4' });
        expect(result.plan.forward).toMatchObject({ send: true, reason: 'unclear_escalated' });
        expect(result.conversation.escalation).toEqual({ reason: 'unclear_escalated', asked: 2 });
      });
    });

    it('a business turn in between starts the count again', async () => {
      const { service } = harness({ classification: unclear(), session: active, llmAnswer: QUESTION_1, earlier: { turns: [first, second, turn(null, 'butuh pintu', 'SALES')], replies: [] } });
      const result = await service.process({ message: 'kak', conversation_id: 'c-1', message_id: 'inbound-5' });
      expect(result.plan.forward.send).toBe(false);
      expect(result.plan.auto_reply.reason).toBe('others_unclear');
    });

    it('follows max_asks from the policy', async () => {
      await withRouting({ unclear_follow_up: { max_asks: 1 } }, async () => {
        const { service } = harness({ classification: unclear(), session: active, earlier: { turns: [first], replies: [QUESTION_1] } });
        const result = await service.process({ message: second.text, conversation_id: 'c-1', message_id: 'inbound-3' });
        expect(result.plan.forward).toMatchObject({ send: true, reason: 'unclear_escalated' });
        expect(result.conversation.escalation).toEqual({ reason: 'unclear_escalated', asked: 1 });
      });
    });

    it('runs on the shipped defaults with a policy published before the block and with one unclear string', async () => {
      const original = policies.get('EXECUTABLE') as { routing: Record<string, unknown> };
      const { unclear_follow_up: _dropped, ...routing } = original.routing;
      policies.set('EXECUTABLE', { ...original, routing });
      try {
        await withOthersMessages({
          unclear: { id: 'Terima kasih sudah menghubungi Integra Group. Agar bisa kami arahkan ke tim yang tepat, boleh dijelaskan sedikit lebih rinci kebutuhan Anda?', en: 'x', zh: 'y' },
          unclear_handover: undefined,
        }, async () => {
          // Turn 2 with the model down: the single string went out on turn 1, so the second variant is shipped code.
          const asked = harness({ classification: unclear(), session: active, llmFails: true, earlier: { turns: [first], replies: ['Terima kasih sudah menghubungi Integra Group. Agar bisa kami arahkan ke tim yang tepat, boleh dijelaskan sedikit lebih rinci kebutuhan Anda?'] } });
          const second = await asked.service.process({ message: 'Ingin mengetahui lokasi', conversation_id: 'c-1', message_id: 'inbound-3' });
          expect(second.plan.auto_reply.text).toMatch(/membeli produk, menawarkan barang atau jasa/);
          expect(second.plan.forward.send).toBe(false);

          // Turn 3: the default max_asks of two holds, and the shipped handover line is used.
          const escalating = harness({ classification: unclear(), session: active, earlier: { turns: [first, turn('unclear', 'lokasi')], replies: [] } });
          const third = await escalating.service.process({ message: 'Tim lelang', conversation_id: 'c-1', message_id: 'inbound-4' });
          expect(third.plan.forward).toMatchObject({ send: true, reason: 'unclear_escalated' });
          expect(third.plan.auto_reply.text).toBe('Baik, pesan Anda kami teruskan ke tim kami agar dapat ditindaklanjuti langsung.');
        });
      } finally {
        policies.set('EXECUTABLE', original);
      }
    });

    it('leaves an unclear message as it was before the follow-up when the unclear reply is switched off', async () => {
      await withRouting({ others_replies: { unclear: false } }, async () => {
        const { service, sessions } = harness({ classification: unclear(), session: active, earlier: { turns: [first, second], replies: [] } });
        const result = await service.process({ message: 'kak', conversation_id: 'c-1', message_id: 'inbound-4' });
        // Nothing asked, nothing escalated: the policy said not to ask, so there is nothing to count.
        expect(result.plan.auto_reply.reason ?? '').not.toMatch(/^others_unclear/);
        expect(result.plan.forward.send).toBe(false);
        expect(result.conversation.escalation).toBeUndefined();
        expect(sessions.earlierTurns).not.toHaveBeenCalled();
      });
    });

    it('answers a bare salutation as before and does not count it', async () => {
      const { service, sessions } = harness({ classification: unclear({ others_reason: 'greeting' }), session: active });
      const result = await service.process({ message: 'Malam', conversation_id: 'c-1', message_id: 'inbound-1' });
      expect(result.plan.auto_reply.reason).toBe('others_salutation');
    });

    it('reads the earlier turns from the session the caller supplies, and never from the database', async () => {
      const { service, sessions } = harness({ classification: unclear() });
      const result = await service.process({
        message: 'Tim lelang', conversation_id: 'sim-1', message_id: 'm-9',
        session: { conversation_id: 'sim-1', status: 'AI_ACTIVE', intake: null, matter: null, last_message_at: null, earlier: { turns: [first, second] as never, replies: [] } },
      });
      expect(sessions.earlierTurns).not.toHaveBeenCalled();
      expect(result.plan.forward.reason).toBe('unclear_escalated');
    });

    it('keeps answering when the history cannot be read', async () => {
      const { service, sessions } = harness({ classification: unclear(), session: active, llmAnswer: QUESTION_1 });
      sessions.earlierTurns.mockRejectedValue(new Error('connection reset'));
      const result = await service.process({ message: 'kak', conversation_id: 'c-1', message_id: 'inbound-2' });
      expect(result.plan.auto_reply).toMatchObject({ send: true, text: QUESTION_1 });
    });
  });
});
