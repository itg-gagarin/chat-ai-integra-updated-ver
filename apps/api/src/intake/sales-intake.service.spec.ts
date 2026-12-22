import { resolve } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { CategoryClassification } from '@integra/shared';
import { RuleFileLoaderService } from '../rules/rule-file-loader.service';
import { RuleSourceAdapterService } from '../rules/rule-source-adapter.service';
import { SalesIntakeService, intakeJsonSchema, type IntakeState } from './sales-intake.service';

/**
 * The intake engine, driven against the committed rule/sales-intake.yaml rather than a fixture,
 * so a change to the shipped checklist shows up here.
 */
describe('SalesIntakeService', () => {
  let document: unknown;

  beforeAll(async () => {
    const files = await new RuleFileLoaderService().load(resolve(__dirname, '../../../../rule'));
    const adapter = new RuleSourceAdapterService();
    document = files.map((file) => adapter.adapt(file))
      .find((source) => source.metadata.kind === 'SALES_INTAKE')!.rawDocument;
  });

  const rules = () => ({ getPolicy: vi.fn((kind: string) => (kind === 'SALES_INTAKE' ? structuredClone(document) : undefined)) });
  const service = (llm: unknown = { structuredChat: vi.fn() }) => new SalesIntakeService(llm as never, rules() as never);

  const classification = (patch: Partial<CategoryClassification> = {}) => ({
    language: 'id' as const, flags: [], is_complaint: false, ...patch,
  });

  const stateWith = (patch: Partial<IntakeState> = {}): IntakeState => ({
    scope: 'short', fields: {}, asked_turns: 0,
    started_at: '2026-09-25T08:00:00.000Z', updated_at: '2026-09-25T08:00:00.000Z',
    handover_reason: null, handed_over_at: null, ...patch,
  });

  const NOW = new Date('2026-09-25T08:05:00.000Z');

  describe('the checklist', () => {
    it('asks five things of a domestic order and six of an export enquiry, in the order Sales set', () => {
      const intake = service();
      expect(intake.fieldsFor('short').map((field) => field.key)).toEqual(['items', 'material', 'quantity', 'lead_time', 'certification']);
      expect(intake.fieldsFor('full').map((field) => field.key))
        .toEqual(['items', 'material', 'volume_containers', 'export_market', 'lead_time', 'certification']);
    });

    it('is switched on in the committed policy', () => {
      expect(service().enabled()).toBe(true);
    });

    it('reports itself off when no policy is loaded, so SALES keeps its old behaviour', () => {
      expect(new SalesIntakeService({} as never).enabled()).toBe(false);
    });

    it('knows whether an intake ever learned the product', () => {
      // The product field is what makes an intake a Sales lead; a country alone is not one.
      expect(service().namesProduct(stateWith({ fields: { export_market: 'US' } }))).toBe(false);
      expect(service().namesProduct(stateWith({ fields: { items: '  ' } }))).toBe(false);
      expect(service().namesProduct(stateWith({ fields: { items: 'kursi rotan' } }))).toBe(true);
    });
  });

  describe('asking', () => {
    it('asks one question, taken verbatim from policy, and runs it on from the lead-in', () => {
      const intake = service();
      const decision = intake.decide({ state: stateWith(), classification: classification(), now: NOW });

      expect(decision.action).toBe('ask');
      if (decision.action !== 'ask') return;
      // One at a time: a buyer on WhatsApp answers a question and ignores a form.
      expect(decision.asked).toHaveLength(1);
      expect(decision.text).toBe(`Terima kasih sudah menghubungi Integra Group. Supaya tim Sales kami bisa menyiapkan penawaran yang pas, kami tanya sedikit dulu ya. ${intake.fieldsFor('short')[0]!.questions.id}`);
      expect(decision.text).not.toContain('\n');
      // The turn counter is what eventually ends the intake, so it has to move with the asking.
      expect(decision.state.asked_turns).toBe(1);
    });

    it('uses the shorter lead-in on later turns, not the greeting again', () => {
      const decision = service().decide({
        state: stateWith({ asked_turns: 1, fields: { items: 'meja kantor' } }),
        classification: classification(), now: NOW,
      });
      expect(decision.text).toContain('Baik, terima kasih.');
      expect(decision.text).not.toContain('Terima kasih sudah menghubungi');
    });

    it('asks in the sender\'s language', () => {
      const decision = service().decide({ state: stateWith(), classification: classification({ language: 'zh' }), now: NOW });
      expect(decision.text).toContain('感谢您联系');
    });

    it('never asks about something already answered', () => {
      const decision = service().decide({
        state: stateWith({ fields: { items: 'kursi rotan', material: 'rotan sintetis', quantity: '200 unit' } }),
        classification: classification(), now: NOW,
      });
      expect(decision.action).toBe('ask');
      if (decision.action !== 'ask') return;
      expect(decision.asked.map((field) => field.key)).toEqual(['lead_time']);
    });
  });

  describe('handing over', () => {
    it('hands over the moment the checklist is complete', () => {
      const decision = service().decide({
        state: stateWith({ fields: { items: 'meja', material: 'jati', quantity: '50', lead_time: 'Desember', certification: 'tidak perlu' } }),
        classification: classification(), now: NOW,
      });
      expect(decision).toMatchObject({ action: 'handover', reason: 'complete' });
      expect(decision.text).toContain('sudah kami teruskan ke tim Sales');
    });

    it('stops asking when the buyer wants a person', () => {
      const decision = service().decide({
        state: stateWith(), classification: classification({ flags: ['human_requested'] }), now: NOW,
      });
      expect(decision).toMatchObject({ action: 'handover', reason: 'human_requested' });
      // The short line, which does not tell the customer why questioning stopped.
      expect(decision.text).toContain('kami teruskan kebutuhan Anda ke tim Sales kami sekarang');
    });

    it.each([
      ['legal_threat_or_abuse', 'flagged'],
      ['money_dispute', 'flagged'],
      ['repeated_chasing', 'flagged'],
    ] as const)('stops asking when %s is flagged', (flag, reason) => {
      const decision = service().decide({ state: stateWith(), classification: classification({ flags: [flag] }), now: NOW });
      expect(decision).toMatchObject({ action: 'handover', reason });
    });

    it('never questions someone who is complaining', () => {
      const decision = service().decide({ state: stateWith(), classification: classification({ is_complaint: true }), now: NOW });
      expect(decision).toMatchObject({ action: 'handover', reason: 'complaint' });
    });

    it('stops when the buyer says they cannot answer', () => {
      const decision = service().decide({
        state: stateWith(), classification: classification(),
        extraction: { buyer_cannot_answer: true }, now: NOW,
      });
      expect(decision).toMatchObject({ action: 'handover', reason: 'buyer_cannot_answer' });
    });

    it('gives up once the round limit is reached rather than pushing one more', () => {
      const decision = service().decide({
        state: stateWith({ asked_turns: 6, fields: { items: 'pintu' } }),
        classification: classification(), now: NOW,
      });
      expect(decision).toMatchObject({ action: 'handover', reason: 'max_turns' });
    });

    it('keeps asking while rounds remain', () => {
      const decision = service().decide({
        state: stateWith({ asked_turns: 3, fields: { items: 'pintu' } }),
        classification: classification(), now: NOW,
      });
      expect(decision.action).toBe('ask');
    });

    it('hands over an enquiry the buyer went quiet on', () => {
      const idle = new Date('2026-09-25T15:00:00.000Z'); // seven hours after the last reply
      const decision = service().decide({ state: stateWith(), classification: classification(), now: idle });
      expect(decision).toMatchObject({ action: 'handover', reason: 'idle_timeout' });
    });

    it('hands over an intake that has run all day, however active it looks', () => {
      const late = new Date('2026-09-26T09:00:00.000Z');
      const decision = service().decide({
        state: stateWith({ updated_at: '2026-09-26T08:55:00.000Z' }),
        classification: classification(), now: late,
      });
      expect(decision).toMatchObject({ action: 'handover', reason: 'max_duration' });
    });

    it('stamps the state so a handed-over conversation cannot start asking again', () => {
      const decision = service().decide({
        state: stateWith({ fields: { items: 'meja', material: 'jati', quantity: '50', lead_time: 'Desember', certification: 'tidak perlu' } }),
        classification: classification(), now: NOW,
      });
      expect(decision.state.handover_reason).toBe('complete');
      expect(decision.state.handed_over_at).toBe(NOW.toISOString());
    });
  });

  describe('a softer intake (2026-10-20)', () => {
    const answered = (state: IntakeState, fields: Record<string, string | null> = {}) =>
      service().merge(state, { scope: state.scope, fields, buyer_cannot_answer: false }, NOW);

    it('hands over at once when the buyer asks for the catalogue, whatever is still missing', () => {
      const intake = service();
      const state = intake.merge(stateWith(), { scope: 'short', fields: { items: 'furniture kayu outdoor' }, buyer_cannot_answer: false, buyer_request: 'catalog' }, NOW);
      const decision = intake.decide({ state, classification: classification(), extraction: { buyer_cannot_answer: false, buyer_request: 'catalog' }, now: NOW });

      expect(decision).toMatchObject({ action: 'handover', reason: 'buyer_request' });
      if (decision.action !== 'handover') return;
      // The salesperson reads first what the buyer is waiting for.
      expect(decision.summary).toContain('- Pembeli meminta: katalog produk');
      expect(decision.summary).toContain('pembeli meminta materi dari tim Sales');
    });

    it('counts replies that answer nothing, but never the opening message', () => {
      expect(answered(stateWith()).unanswered_turns).toBe(0);
      const once = answered(stateWith({ asked_turns: 1 }));
      expect(once.unanswered_turns).toBe(1);
      expect(answered(once).unanswered_turns).toBe(2);
      // Any new answer clears the count.
      expect(answered(once, { material: 'kayu jati' }).unanswered_turns).toBe(0);
    });

    it('hands over after two replies in a row that answer nothing', () => {
      const decision = service().decide({
        state: stateWith({ asked_turns: 3, unanswered_turns: 2, fields: { items: 'meja' } }),
        classification: classification(), now: NOW,
      });
      expect(decision).toMatchObject({ action: 'handover', reason: 'unanswered' });
    });

    it('puts a question at most twice, then moves past it', () => {
      const decision = service().decide({
        state: stateWith({ asked_turns: 2, fields: { items: 'meja' }, asked_fields: { material: 2 } }),
        classification: classification(), now: NOW,
      });
      expect(decision.action).toBe('ask');
      if (decision.action !== 'ask') return;
      expect(decision.asked.map((field) => field.key)).toEqual(['quantity']);
      expect(decision.state.asked_fields).toMatchObject({ material: 2, quantity: 1 });
    });

    it('hands over once every open question has been put twice', () => {
      const decision = service().decide({
        state: stateWith({
          asked_turns: 4, fields: { items: 'meja', material: 'jati', quantity: '10' },
          asked_fields: { lead_time: 2, certification: 2 },
        }),
        classification: classification(), now: NOW,
      });
      expect(decision).toMatchObject({ action: 'handover', reason: 'unanswered' });
    });

    it('answers a buyer who asked something of their own, and asks nothing that turn', () => {
      const decision = service().decide({
        state: stateWith({ asked_turns: 2, unanswered_turns: 1, fields: { items: 'meja' }, asked_fields: { material: 1 } }),
        classification: classification(), extraction: { buyer_cannot_answer: false, buyer_asked: true }, now: NOW,
      });
      expect(decision.action).toBe('acknowledge');
      expect(decision.state.asked_turns).toBe(3);
      // Nothing was asked, so no question is charged against its two tries.
      expect(decision.state.asked_fields).toEqual({ material: 1 });
    });

    it('still asks when the buyer answered and also asked something', () => {
      const decision = service().decide({
        state: stateWith({ asked_turns: 1, unanswered_turns: 0, fields: { items: 'meja', material: 'jati' } }),
        classification: classification(), extraction: { buyer_cannot_answer: false, buyer_asked: true }, now: NOW,
      });
      expect(decision.action).toBe('ask');
    });
  });

  describe('the summary the salesperson receives', () => {
    it('lists every checklist field, including what is still missing', () => {
      const intake = service();
      const summary = intake.summary(stateWith({ fields: { items: 'meja makan jati', quantity: '20 set' }, handover_reason: 'max_turns' }));
      expect(summary).toContain('2/5 terisi');
      expect(summary).toContain('batas pertanyaan tercapai');
      expect(summary).toContain('- Produk yang dibutuhkan: meja makan jati');
      // Naming the gap is the point: the salesperson knows what to open the call with.
      expect(summary).toContain('- Target waktu: belum disebutkan');
    });

    it('describes an export enquiry against the full checklist', () => {
      const summary = service().summary(stateWith({ scope: 'full', fields: { items: 'kursi rotan', export_market: 'Jerman' } }));
      expect(summary).toContain('2/6 terisi');
      expect(summary).toContain('- Negara tujuan: Jerman');
    });
  });

  describe('merging what the buyer said', () => {
    it('keeps an answer already collected when a later message says nothing about it', () => {
      const intake = service();
      const merged = intake.merge(
        stateWith({ fields: { items: 'meja kantor' } }),
        { scope: 'short', fields: { items: null, quantity: '100 unit' }, buyer_cannot_answer: false },
      );
      expect(merged.fields).toEqual({ items: 'meja kantor', quantity: '100 unit' });
    });

    it('widens to the full checklist but never narrows back', () => {
      const intake = service();
      const widened = intake.merge(stateWith(), { scope: 'full', fields: {}, buyer_cannot_answer: false });
      expect(widened.scope).toBe('full');
      const kept = intake.merge(widened, { scope: 'short', fields: {}, buyer_cannot_answer: false });
      expect(kept.scope).toBe('full');
    });

    it('ignores a key that is not in the checklist', () => {
      const merged = service().merge(stateWith(), { scope: 'short', fields: { invented: 'x' }, buyer_cannot_answer: false } as never);
      expect(merged.fields).toEqual({});
    });

    it('clamps an answer that arrived as an essay', () => {
      const merged = service().merge(stateWith(), { scope: 'short', fields: { items: 'x'.repeat(500) }, buyer_cannot_answer: false });
      expect(merged.fields.items!.length).toBeLessThanOrEqual(300);
    });
  });

  describe('extraction', () => {
    const llmReturning = (value: unknown) => ({
      structuredChat: vi.fn(async (_messages: unknown, parse: (value: unknown) => unknown) => ({ content: parse(value) })),
    });

    it('asks the provider only about the checklist keys, and never for a reply', async () => {
      const llm = llmReturning({ scope: 'short', fields: { items: 'lemari' }, buyer_cannot_answer: false });
      const intake = service(llm);
      await intake.extract({ message: 'Butuh lemari pakaian 50 unit', state: stateWith() });

      const [messages, , options] = llm.structuredChat.mock.calls[0]!;
      expect(options).toMatchObject({ purpose: 'intake_extract' });
      const system = (messages as Array<{ role: string; content: string }>).find((message) => message.role === 'system')!.content;
      expect(system).toContain('You never write a reply and you never ask a question');
      // "Tidak ada" to the certification question is an answer; read as silence, it stalled intakes.
      expect(system).toContain('A plain no is an answer, not silence');
      const schema = (options as { json_schema: { properties: { fields: { required: string[] } } } }).json_schema;
      expect(schema.properties.fields.required).toEqual(intake.fields().map((field) => field.key));
    });

    it('drops anything the model returned that is not a checklist key', async () => {
      const llm = llmReturning({ scope: 'short', fields: { items: 'lemari', price: 'Rp 5 juta' }, buyer_cannot_answer: false });
      const extraction = await service(llm).extract({ message: 'Butuh lemari', state: stateWith() });
      expect(extraction.fields.items).toBe('lemari');
      expect(extraction.fields).not.toHaveProperty('price');
    });

    it('treats a provider failure as "learned nothing", never as a failed message', async () => {
      const llm = { structuredChat: vi.fn().mockRejectedValue(new Error('provider down')) };
      const extraction = await service(llm).extract({ message: 'Butuh lemari', state: stateWith() });
      expect(extraction).toEqual({ scope: 'short', fields: {}, buyer_cannot_answer: false });
    });
  });

  describe('the JSON schema handed to the provider', () => {
    it('uses no keyword the provider rejects', () => {
      const schema = intakeJsonSchema(service().fields());
      const keywords = (value: unknown): string[] => {
        if (Array.isArray(value)) return value.flatMap(keywords);
        if (!value || typeof value !== 'object') return [];
        return Object.entries(value).flatMap(([key, nested]) => [key, ...keywords(nested)]);
      };
      // maxItems on an array is a 400 from Anthropic, and a 400 here loses the whole turn.
      expect(keywords(schema)).not.toContain('maxItems');
    });

    it('permits null for every field, because "not said" is the common answer', () => {
      const schema = intakeJsonSchema(service().fields()) as { properties: { fields: { properties: Record<string, { anyOf: unknown[] }> } } };
      for (const property of Object.values(schema.properties.fields.properties)) {
        expect(property.anyOf).toContainEqual({ type: 'null' });
      }
    });

    it('asks for the buyer\'s own request and whether they asked something back', () => {
      const schema = intakeJsonSchema(service().fields()) as { required: string[]; properties: Record<string, { anyOf?: unknown[] }> };
      expect(schema.required).toEqual(expect.arrayContaining(['buyer_request', 'buyer_asked']));
      expect(schema.properties.buyer_request!.anyOf).toContainEqual({ type: 'null' });
    });
  });
});
