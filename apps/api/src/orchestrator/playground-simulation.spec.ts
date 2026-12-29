import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { CategoryClassification } from '@integra/shared';
import { GatewayClientService } from '../channels/gateway-client.service';
import { SalesIntakeService } from '../intake/sales-intake.service';
import { MailerService } from '../mail/mailer.service';
import { PicForwardPreviewService } from '../pic/pic-forward-preview.service';
import { PicRegistryService } from '../pic/pic-registry.service';
import { PromptService } from '../prompt/prompt.service';
import { ProductRouterService } from '../rules/product-router.service';
import { RuleFileLoaderService } from '../rules/rule-file-loader.service';
import { RuleSourceAdapterService } from '../rules/rule-source-adapter.service';
import { ZodBody } from '../rules/zod-body.pipe';
import { ClassifierService, type ClassifyMessageInput } from '../classifier/classifier.service';
import { CategoryRouterService } from './category-router.service';
import { OrchestratorService } from './orchestrator.service';
import { OutputValidatorService } from './output-validator.service';
import { SimContactSchema, SimInboundSchema, type SimContact, type SimConversation } from './playground-simulation.schema';
import { PlaygroundSimulationService } from './playground-simulation.service';

/**
 * The simulation end to end: the real orchestrator, the real rule files, the real PIC chain — over
 * a database that only answers SELECTs on pic_contacts and records everything it is asked. Only the
 * model is scripted. Every scenario from the plan (§3.3) runs here, and every one ends by checking
 * that nothing was written, queued or sent.
 */

const ADMIN = { id: 'admin-1', email: 'admin@example.test', name: 'Rina Admin' };
const T0 = Date.parse('2026-10-28T03:00:00Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const HOUR = 60;

let policies: Map<string, unknown>;
beforeAll(async () => {
  const files = await new RuleFileLoaderService().load(resolve(__dirname, '../../../../rule'));
  const adapter = new RuleSourceAdapterService();
  policies = new Map(files.map((file) => adapter.adapt(file)).map((source) => [source.metadata.kind, source.rawDocument]));
});

afterEach(() => vi.restoreAllMocks());

const classification = (patch: Partial<CategoryClassification> = {}): CategoryClassification => ({
  category: 'OTHERS', language: 'id', confidence: 'high', has_cv: false, needs_manual_review: false,
  summary: 'Pesan pelanggan.', others_reason: null, flags: [], is_complaint: false,
  product_category: null, product_confidence: 'unknown', product_reason: '', ...patch,
});

/** The scripted model: a category per message, and what the intake reads out of it. */
function classify(message: string): CategoryClassification {
  // The playground types text only; "[video]" stands in for a file sent without a caption.
  if (/^\[video\]$/.test(message.trim())) return classification({ others_reason: 'media_no_caption', summary: 'Video tanpa keterangan.' });
  if (/rel geser|engsel/i.test(message)) return classification({ category: 'SUPPLIER', summary: 'Pabrik rel geser dan engsel menawarkan produknya.' });
  if (/magang|lowongan|melamar/i.test(message)) return classification({ category: 'JOB', summary: 'Pelamar bertanya soal magang.' });
  if (/pintu|kusen/i.test(message)) return classification({ category: 'SALES', summary: 'Pembeli butuh pintu kamar hotel.' });
  if (/update/i.test(message)) return classification({ category: 'SALES', confidence: 'low', summary: 'Pembeli menanyakan kabar.' });
  // The case of 2026-10-30: heavy equipment, after-sales, an auction team. Nobody could place it.
  // A plain unclear message asking for a person: forwarded anyway because of the label (F1).
  if (/orang dalam/i.test(message)) return classification({ others_reason: 'unclear', confidence: 'low', flags: ['human_requested'], summary: 'Minta nomor orang dalam.' });
  if (/alat berat|lelang/i.test(message)) return classification({ others_reason: 'unclear', confidence: 'low', needs_manual_review: true, summary: 'Menanyakan alat berat.' });
  return classification({ category: 'OTHERS', others_reason: 'greeting', summary: 'Salam atau ucapan terima kasih.' });
}

function extraction(message: string) {
  return /pintu/i.test(message)
    ? { scope: 'short', fields: { items: 'pintu kamar hotel', quantity: '120 unit' }, buyer_cannot_answer: false, buyer_request: null, buyer_asked: false }
    : { scope: 'short', fields: {}, buyer_cannot_answer: false, buyer_request: null, buyer_asked: false };
}

/** A database that answers the PIC registry's reads and records every statement it is sent. */
function readOnlyDatabase() {
  const statements: string[] = [];
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    statements.push(sql);
    if (/FROM pic_contacts/.test(sql) && typeof values[0] === 'string') {
      const key = values[0];
      return {
        rows: [{
          id: `00000000-0000-4000-8000-${String(key.length).padStart(12, '0')}`, category: key.split('_')[0], routing_key: key,
          name: `${key} PIC`, wa_number: '628000000002', email: `${key.toLowerCase()}@example.test`, contact_share: 'both', priority: 1, active: true,
        }],
        rowCount: 1,
      };
    }
    return { rows: [], rowCount: 0 };
  });
  const transaction = vi.fn(async () => { throw new Error('The simulation must not open a transaction'); });
  return { query, transaction, statements };
}

function harness(options: { unclearModel?: 'up' | 'down'; classifier?: (registry: { getPolicy: (kind: string) => unknown }) => unknown } = {}) {
  const unclearModel = options.unclearModel ?? 'up';
  const ruleRegistry = { getPolicy: vi.fn((kind: string) => structuredClone(policies.get(kind))) };
  const database = readOnlyDatabase();
  const registry = new PicRegistryService(database as never, ruleRegistry as never);
  const router = new CategoryRouterService(registry, ruleRegistry as never, new ProductRouterService(ruleRegistry as never));
  const classifier = (options.classifier?.(ruleRegistry) ?? {
    classifyMessage: vi.fn(async (input: { message: string }) => classify(input.message)),
    classifyProduct: vi.fn().mockResolvedValue({ product_category: null, product_confidence: 'unknown', product_reason: '' }),
  }) as { classifyMessage: ReturnType<typeof vi.fn>; classifyProduct: ReturnType<typeof vi.fn> };
  const llm = {
    chat: vi.fn(async (messages: Array<{ role: string; content: string }>, options: { purpose?: string } = {}) => {
      if (options.purpose === 'unclear_reply') {
        if (unclearModel === 'down') throw new Error('Anthropic 529: overloaded');
        // The second question is asked from another angle, as the prompt tells it to.
        const second = messages.some((message) => message.content.includes('DIFFERENT ANGLE'));
        return {
          content: second
            ? 'Baik. Apakah Anda ingin membeli alat berat, menjualnya, atau menanyakan layanan purna jual?'
            : 'Terima kasih sudah menghubungi Integra Group. Informasi apa yang Anda cari tentang alat berat tersebut?',
          model: 'claude-test', usage: {},
        };
      }
      return { content: 'Terima kasih, pesan Anda sudah kami terima dan kami teruskan ke tim terkait.', model: 'claude-test', usage: {} };
    }),
    structuredChat: vi.fn(async (messages: Array<{ content: string }>, parse: (value: unknown) => unknown) => ({
      content: parse(extraction(messages[messages.length - 1]!.content.split('CURRENT MESSAGE:\n')[1] ?? '')),
    })),
  };
  const intake = new SalesIntakeService(llm as never, ruleRegistry as never);
  const prompts = new PromptService(ruleRegistry as never);
  // The orchestrator's own session lookup must never run: the simulation always hands one in.
  const sessions = { load: vi.fn(async () => { throw new Error('session read from the database'); }) };
  const orchestrator = new OrchestratorService(
    classifier as never, router, llm as never, prompts, new OutputValidatorService(),
    { retrieve: vi.fn().mockResolvedValue([]) } as never, intake, sessions as never,
  );
  const service = new PlaygroundSimulationService(orchestrator, intake, prompts, new PicForwardPreviewService(registry));
  // Traps on everything that can reach the outside world.
  const gatewaySend = vi.spyOn(GatewayClientService.prototype, 'send');
  const mailerSend = vi.spyOn(MailerService.prototype, 'send');

  /** Holds the contact the way the browser does: the response replaces it. */
  let contact: SimContact = { id: '10000000-0000-4000-8000-000000000001', name: 'Budi Hotel', number: '628000000123', conversations: [] };
  let swept: string | null = null;
  const keep = <T extends { contact: SimContact; swept_until?: string }>(out: T) => {
    // What goes back to the browser must be what the browser may send next time.
    contact = SimContactSchema.parse(out.contact);
    swept = out.swept_until ?? swept;
    return out;
  };
  const sim = {
    get contact() { return contact; },
    conversation(id: string) { return contact.conversations.find((c) => c.id === id)!; },
    newest(): SimConversation { return [...contact.conversations].sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))[0]!; },
    say: async (text: string, minute: number) => keep(await service.inbound({ contact, text, at: at(minute), swept_until: swept })).report,
    process: async (conversationId: string, messageId: string, minute: number) =>
      keep(await service.process({ contact, conversation_id: conversationId, message_id: messageId, now: at(minute), swept_until: swept })).report,
    advance: async (minute: number) => keep(await service.sweep({ contact, from: swept, to: at(minute) })),
    close: async (conversationId: string, minute: number) => keep(await service.close({ contact, conversation_id: conversationId, now: at(minute), swept_until: swept })),
    takeOver: async (conversationId: string, minute: number) => keep(await service.takeOver({ contact, conversation_id: conversationId, now: at(minute), swept_until: swept }, ADMIN)),
    reply: async (conversationId: string, text: string, minute: number) => keep(await service.agentReply({ contact, conversation_id: conversationId, text, now: at(minute), swept_until: swept }, ADMIN)),
  };

  const assertNothingLeft = () => {
    const writes = database.statements.filter((sql) => /\b(INSERT|UPDATE|DELETE|UPSERT|TRUNCATE)\b/i.test(sql));
    expect(writes).toEqual([]);
    expect(database.statements.every((sql) => /^\s*SELECT\b/i.test(sql))).toBe(true);
    expect(database.transaction).not.toHaveBeenCalled();
    expect(gatewaySend).not.toHaveBeenCalled();
    expect(mailerSend).not.toHaveBeenCalled();
  };
  return { sim, classifier, llm, database, assertNothingLeft };
}

const kinds = (conversation: SimConversation) => conversation.messages.map((message) => message.kind);

describe('PlaygroundSimulationService — the WhatsApp path over a browser snapshot', () => {
  it('classifies with the same labelled-example lookup as the WhatsApp pipeline (2026-11-04)', async () => {
    // The real classifier, as the pipeline builds it; only the model and the example lookup are scripted.
    const lookup = vi.fn(async () => [{
      id: 'aaaaaaaa-0000-4000-8000-00000000000a', text: 'kami pabrik engsel, mau menawarkan produk', language: 'id',
      category: 'SUPPLIER', others_reason: null, product_category: null, note: 'vendor, not a buyer', similarity: 0.9,
    }]);
    const classifierLlm = {
      structuredChat: vi.fn(async (messages: Array<{ content: string }>, parse: (value: unknown) => unknown) => ({
        content: parse(classify(messages[messages.length - 1]!.content.split('CURRENT MESSAGE:\n')[1] ?? '')), model: 'claude-test', usage: {},
      })),
    };
    const { sim, assertNothingLeft } = harness({
      classifier: (registry) => {
        const real = new ClassifierService(classifierLlm as never, registry as never, undefined, undefined, { lookup } as never);
        return { classifyMessage: vi.fn((input: ClassifyMessageInput) => real.classifyMessage(input)), classifyProduct: vi.fn((message: string) => real.classifyProduct(message)) };
      },
    });
    const said = await sim.say('Jika Anda berencana membeli rel geser dan engsel, hubungi pabrik kami', 0);
    await sim.process(said.conversation_id, said.message_id, 0.5);
    expect(lookup).toHaveBeenCalledWith('Jika Anda berencana membeli rel geser dan engsel, hubungi pabrik kami', expect.objectContaining({ enabled: true }), expect.anything());
    const system = (classifierLlm.structuredChat.mock.calls[0]![0] as Array<{ content: string }>)[0]!.content;
    expect(system).toContain('MESSAGES STAFF HAVE LABELLED (closest to this one)');
    expect(system).toContain('-> SUPPLIER — "vendor, not a buyer"');
    expect(sim.conversation(said.conversation_id).matter).toMatchObject({ category: 'SUPPLIER' });
    // The result the browser shows says which examples were used, as the pipeline stores them.
    const anchor = sim.conversation(said.conversation_id).messages.find((m) => m.id === said.message_id)!;
    expect(anchor.result?.labelled_examples).toEqual([{ id: 'aaaaaaaa-0000-4000-8000-00000000000a', similarity: 0.9 }]);
    assertNothingLeft();
  });


  it('clarifies an OTHERS conversation in place instead of splitting it (2026-10-30)', async () => {
    const { sim, assertNothingLeft } = harness();
    // 10:09 a video without a caption: OTHERS, acknowledged, forwarded to the General PIC.
    const files = await sim.say('[video]', 0);
    await sim.process(files.conversation_id, files.message_id, 0.5);
    const before = sim.conversation(files.conversation_id);
    expect(before.status).toBe('HANDED_OVER');
    expect(before.matter).toMatchObject({ category: 'OTHERS' });

    // 10:19 the customer explains: a supplier of drawer slides and hinges.
    const explained = await sim.say('Jika Anda berencana membeli rel geser dan engsel, hubungi pabrik kami', 10);
    expect(explained).toMatchObject({ conversation_id: files.conversation_id, created: false });
    const report = await sim.process(explained.conversation_id, explained.message_id, 10.5);

    // One conversation, now SUPPLIER: answered and forwarded as a first SUPPLIER message would be.
    expect(sim.contact.conversations).toHaveLength(1);
    expect(report).toMatchObject({ conversation_id: files.conversation_id });
    const after = sim.conversation(files.conversation_id);
    expect(after.matter).toMatchObject({ category: 'SUPPLIER', routing_key: 'SUPPLIER', pic_name: 'SUPPLIER PIC' });
    expect(['HANDED_OVER', 'CONTACT_SENT']).toContain(after.status);
    expect(after.refined).toMatchObject({ from: 'OTHERS', others_reason: 'media_no_caption', to: 'SUPPLIER', inbound_message_id: explained.message_id });
    const anchor = after.messages.find((m) => m.id === explained.message_id)!;
    expect(anchor.result).toMatchObject({
      category: 'SUPPLIER', mode: 'single_shot', new_matter: false, label_source: 'classifier',
      auto_reply: { status: 'SENT' }, forward: { status: 'SENT', pic_name: 'SUPPLIER PIC' },
    });
    expect(kinds(after)).toEqual(['customer', 'assistant', 'customer', 'assistant']);
    expect(after.messages.some((m) => m.event?.code === 'moved_out')).toBe(false);
    assertNothingLeft();
  });

  describe('a message nobody could place, three times (2026-10-30)', () => {
    const CASE = [
      'Mohon info untuk keberadaan alat berat yang di jual apa benar di jalan betro dan milik integra grup',
      'Ingin mengetahui lokasi purna jual alat berat milik integra grup',
      'Tim lelang alat berat',
    ];

    async function play(unclearModel: 'up' | 'down') {
      const h = harness({ unclearModel });
      const greeting = await h.sim.say('Malam 🙏🏻', 0);
      await h.sim.process(greeting.conversation_id, greeting.message_id, 0.5);
      const ids: string[] = [];
      for (const [index, text] of CASE.entries()) {
        const said = await h.sim.say(text, 2 + index * 2);
        expect(said).toMatchObject({ conversation_id: greeting.conversation_id, created: false });
        await h.sim.process(said.conversation_id, said.message_id, 2.5 + index * 2);
        ids.push(said.message_id);
      }
      const conversation = h.sim.conversation(greeting.conversation_id);
      const result = (id: string) => conversation.messages.find((m) => m.id === id)!.result!;
      return { ...h, conversation, ids, result };
    }

    it('asks two different questions, then tells the customer and forwards to the General PIC', async () => {
      const { conversation, ids, result, llm, assertNothingLeft } = await play('up');
      const [first, second, third] = ids.map(result);

      expect(first).toMatchObject({ category: 'OTHERS', others_reason: 'unclear', auto_reply: { status: 'SENT', reason: 'others_unclear', generated: true }, forward: { status: 'WITHHELD' } });
      expect(second).toMatchObject({ auto_reply: { status: 'SENT', reason: 'others_unclear', generated: true }, forward: { status: 'WITHHELD' } });
      expect(third).toMatchObject({
        auto_reply: { status: 'SENT', reason: 'others_unclear_handover', generated: false },
        forward: { status: 'SENT', reason: 'unclear_escalated', pic_name: 'OTHERS PIC' },
        session_state: 'handed_over',
      });
      // The General PIC reads the whole exchange in the forward.
      expect(third!.forward.summary).toContain(CASE[0]);
      expect(third!.forward.summary).toContain(CASE[1]);
      expect(third!.forward.summary).toContain(CASE[2]);
      expect(third!.forward.summary).not.toContain('Malam');

      expect(conversation.status).toBe('HANDED_OVER');
      expect(conversation.matter).toMatchObject({ category: 'OTHERS', routing_key: 'OTHERS', pic_name: 'OTHERS PIC' });
      expect(conversation.escalated).toMatchObject({ reason: 'unclear_escalated', asked: 2, inbound_message_id: ids[2] });

      // Greeting, two questions, the handover line: four replies, no two alike.
      const replies = conversation.messages.filter((m) => m.kind === 'assistant').map((m) => m.text);
      expect(replies).toHaveLength(4);
      expect(new Set(replies).size).toBe(4);
      expect(llm.chat.mock.calls.filter(([, options]) => (options as { purpose?: string }).purpose === 'unclear_reply')).toHaveLength(2);
      assertNothingLeft();
    });

    it('sends two different policy variants when the model is down, and still hands over on the third', async () => {
      const { conversation, ids, result, assertNothingLeft } = await play('down');
      const [first, second, third] = ids.map(result);
      expect(first!.validation_errors).toEqual(['generation_failed']);
      expect(second!.auto_reply).toMatchObject({ status: 'SENT', generated: false });
      expect(third!.forward).toMatchObject({ status: 'SENT', reason: 'unclear_escalated' });
      const replies = conversation.messages.filter((m) => m.kind === 'assistant').map((m) => m.text);
      expect(new Set(replies).size).toBe(replies.length);
      expect(conversation.status).toBe('HANDED_OVER');
      assertNothingLeft();
    });

    it('tells the customer it went to the team when a turn is forwarded anyway, instead of asking (F1)', async () => {
      const { sim, llm, assertNothingLeft } = harness();
      const first = await sim.say(CASE[0]!, 0);
      await sim.process(first.conversation_id, first.message_id, 0.5);
      const flagged = await sim.say('pokoknya saya butuh nomor orang dalam, urgent', 2);
      await sim.process(flagged.conversation_id, flagged.message_id, 2.5);
      const conversation = sim.conversation(first.conversation_id);
      const result = conversation.messages.find((m) => m.id === flagged.message_id)!.result!;
      expect(result).toMatchObject({
        flags: ['human_requested'], auto_reply: { status: 'SENT', reason: 'others_unclear_handover', generated: false },
        forward: { status: 'SENT', pic_name: 'OTHERS PIC', reason: null }, session_state: 'handed_over',
      });
      const replies = conversation.messages.filter((m) => m.kind === 'assistant').map((m) => m.text);
      expect(replies[1]).toBe('Baik, pesan Anda kami teruskan ke tim kami agar dapat ditindaklanjuti langsung.');
      expect(new Set(replies).size).toBe(replies.length);
      expect(conversation.status).toBe('HANDED_OVER');
      expect(conversation.escalated).toBeNull();
      // Only the first turn asked a question.
      expect(llm.chat.mock.calls.filter(([, options]) => (options as { purpose?: string }).purpose === 'unclear_reply')).toHaveLength(1);
      assertNothingLeft();
    });

    it('relays what follows to the General PIC, and a clear message then clarifies it', async () => {
      const { sim, conversation, assertNothingLeft } = await play('up');
      const more = await sim.say('Tim lelang alat berat yang di jalan betro', 10);
      await sim.process(more.conversation_id, more.message_id, 10.5);
      expect(sim.conversation(conversation.id).messages.find((m) => m.id === more.message_id)!.result).toMatchObject({ mode: 'relay', forward: { status: 'SENT' } });
      const clear = await sim.say('Saya butuh 120 pintu kamar hotel', 12);
      await sim.process(clear.conversation_id, clear.message_id, 12.5);
      expect(sim.contact.conversations).toHaveLength(1);
      expect(sim.conversation(conversation.id).refined).toMatchObject({ from: 'OTHERS', others_reason: 'unclear', to: 'SALES' });
      assertNothingLeft();
    });
  });

  it('merges a burst of bubbles into one processing, as the worker does', async () => {
    const { sim, classifier, assertNothingLeft } = harness();
    const first = await sim.say('Halo', 0);
    await sim.say('mau tanya', 0.1);
    const last = await sim.say('Butuh 120 unit pintu kamar hotel lengkap dengan kusen', 0.2);
    expect(new Set([first.conversation_id, last.conversation_id]).size).toBe(1);

    // The older bubble's turn comes first and steps aside for the newer one.
    expect(await sim.process(first.conversation_id, first.message_id, 0.5)).toEqual({ skipped: 'newer_message_pending' });
    expect(classifier.classifyMessage).not.toHaveBeenCalled();

    const report = await sim.process(last.conversation_id, last.message_id, 0.6);
    expect(report).toMatchObject({ burst: expect.arrayContaining([first.message_id, last.message_id]), session_state: 'intake' });
    expect(classifier.classifyMessage).toHaveBeenCalledOnce();
    expect(classifier.classifyMessage.mock.calls[0]![0]).toMatchObject({ message: 'Halo\nmau tanya\nButuh 120 unit pintu kamar hotel lengkap dengan kusen' });

    const conversation = sim.conversation(last.conversation_id);
    expect(conversation.status).toBe('INTAKE');
    expect(conversation.messages.filter((m) => m.kind === 'customer').every((m) => m.processed_in === last.message_id)).toBe(true);
    const anchor = conversation.messages.find((m) => m.id === last.message_id)!;
    expect(anchor.result).toMatchObject({ category: 'SALES', merged: 3, mode: 'intake_ask', auto_reply: { status: 'SENT' }, forward: { status: 'SKIPPED' } });
    expect(kinds(conversation)).toEqual(['customer', 'customer', 'customer', 'assistant']);
    assertNothingLeft();
  });

  // Replay of a chat an admin tried on 2026-12-29: five answers with the same link, five emails.
  it('stops answering an applicant who keeps chasing, and emails the PIC only about what is new', async () => {
    const { sim } = harness({ classifier: () => ({
      classifyMessage: vi.fn(async ({ message }: { message: string }) => classification({
        category: 'JOB', confidence: 'high', others_reason: null, flags: /lowongan pekerjaan di/.test(message) ? [] : ['repeated_chasing'], summary: 'Pelamar.',
      })),
      classifyProduct: vi.fn(),
    }) });
    const said = [
      'apakah ada lowongan pekerjaan di pt integra mohon izin bertanya', 'Saya sudah kirim gmail tpi masih belum ada respon kak',
      'ada yang bisa dikontak kah kak untuk lowongan pekerjaannya', 'sudah saya kirim', 'gimana kok bleum ada kabar?', 'halo kok belum ada kabar??',
      'nama saya Contoh, melamar posisi admin',
    ];
    let id = '';
    const results = [];
    for (const [index, text] of said.entries()) {
      const opened = await sim.say(text, index);
      id = opened.conversation_id;
      await sim.process(id, opened.message_id, index + 0.5);
      results.push(sim.conversation(id).messages.find((m) => m.id === opened.message_id)!.result!);
    }
    const replies = sim.conversation(id).messages.filter((m) => m.kind === 'assistant').map((m) => m.text);
    expect(results.map((r) => r.auto_reply.status)).toEqual(['SENT', 'SENT', 'SENT', 'SKIPPED', 'SKIPPED', 'SKIPPED', 'SKIPPED']);
    expect(results.map((r) => r.forward.status)).toEqual(['SENT', 'SENT', 'SKIPPED', 'SKIPPED', 'SKIPPED', 'SKIPPED', 'SENT']);
    // Silent or not, every message keeps the conversation's label.
    expect(results.map((r) => r.category)).toEqual(Array(7).fill('JOB'));
    expect(results.map((r) => r.alert)).toEqual(Array(7).fill(null));
    expect(replies.filter((text) => text.includes('https://'))).toHaveLength(1);
    expect(replies[1]).not.toContain('628000000002');
    expect(replies[2]).toContain('628000000002');
    expect(new Set(replies).size).toBe(3);
  });

  it('hands an abandoned intake over after "Advance time", then stays quiet in the window and starts afresh after it', async () => {
    const { sim, classifier, assertNothingLeft } = harness();
    const opened = await sim.say('Butuh 120 unit pintu kamar hotel', 0);
    await sim.process(opened.conversation_id, opened.message_id, 0.5);
    expect(sim.conversation(opened.conversation_id).status).toBe('INTAKE');

    // The buyer stops answering. Seven hours later the sweeper has handed it over.
    await sim.advance(7 * HOUR);
    const handed = sim.conversation(opened.conversation_id);
    expect(handed.status).toBe('CONTACT_SENT');
    expect(handed.intake?.handover_reason).toBe('idle_timeout');
    expect(handed.matter).toMatchObject({ category: 'SALES', pic_name: 'SALES PIC', contact_closed: true });
    // At the moment the window ended, not at the moment the clock was moved to.
    expect(Date.parse(handed.matter!.handed_over_at)).toBe(T0 + 0.5 * 60_000 + 6 * 3_600_000);
    const line = handed.messages.find((m) => m.kind === 'handover_line')!;
    expect(line.text).toContain('628000000002');
    expect(handed.messages.find((m) => m.event?.code === 'intake_handed_over')!.event).toMatchObject({
      reason: 'idle_timeout', status: 'SENT', pic_name: 'SALES PIC', pic_email: 'sales@example.test',
    });

    // A thank-you inside the quiet window is read, then filed under the conversation, unanswered.
    const followUp = await sim.say('baik pak terima kasih', 8 * HOUR);
    expect(followUp).toMatchObject({ conversation_id: opened.conversation_id, created: false });
    const calls = classifier.classifyMessage.mock.calls.length;
    await sim.process(followUp.conversation_id, followUp.message_id, 8 * HOUR + 1);
    expect(classifier.classifyMessage.mock.calls.length).toBe(calls + 1);
    const quiet = sim.conversation(opened.conversation_id);
    expect(quiet.messages.filter((m) => m.kind === 'assistant')).toHaveLength(1);
    expect(quiet.messages.find((m) => m.id === followUp.message_id)!.result).toMatchObject({
      mode: 'redirect', category: 'SALES', label_source: 'conversation', auto_reply: { status: 'SKIPPED' }, forward: { status: 'SKIPPED' },
    });
    expect(quiet.status).toBe('CONTACT_SENT');

    // 24 hours after the last message the window is over: the sweeper closed it, and the next message starts anew.
    await sim.advance(31 * HOUR);
    expect(sim.conversation(opened.conversation_id).status).toBe('CONTACT_SENT');
    await sim.advance(33 * HOUR);
    expect(sim.conversation(opened.conversation_id).status).toBe('CLOSED');
    expect(sim.conversation(opened.conversation_id).messages.some((m) => m.event?.code === 'closed' && m.event.reason === 'quiet_window')).toBe(true);
    const fresh = await sim.say('Halo, ada lowongan magang?', 33 * HOUR + 5);
    expect(fresh.created).toBe(true);
    expect(fresh.conversation_id).not.toBe(opened.conversation_id);
    assertNothingLeft();
  });

  it('splits a new matter into its own conversation and hands the abandoned intake over', async () => {
    const { sim, assertNothingLeft } = harness();
    const sales = await sim.say('Butuh 120 unit pintu kamar hotel', 0);
    await sim.process(sales.conversation_id, sales.message_id, 0.5);

    const job = await sim.say('Oh ya, saya juga mau melamar, ada lowongan magang?', 10);
    expect(job.conversation_id).toBe(sales.conversation_id);
    const report = await sim.process(job.conversation_id, job.message_id, 10.5);

    const old = sim.conversation(sales.conversation_id);
    const moved = sim.conversation((report as { conversation_id: string }).conversation_id);
    expect(moved.id).not.toBe(old.id);
    expect(old.status).toBe('CLOSED');
    expect(old.intake?.handover_reason).toBe('subject_changed');
    expect(old.messages.find((m) => m.event?.code === 'intake_handed_over')!.event).toMatchObject({ reason: 'subject_changed', status: 'SENT' });
    // No line to the buyer for a subject change: they are already talking about something else.
    expect(old.messages.some((m) => m.kind === 'handover_line')).toBe(false);
    expect(moved.messages.find((m) => m.id === job.message_id)!.result).toMatchObject({ category: 'JOB', new_matter: true });
    expect(moved.messages.some((m) => m.kind === 'assistant')).toBe(true);
    assertNothingLeft();
  });

  it('keeps the bot silent once taken over, records agent replies, and closes 24 hours after the last one', async () => {
    const { sim, assertNothingLeft } = harness();
    const sales = await sim.say('Butuh 120 unit pintu kamar hotel', 0);
    await sim.process(sales.conversation_id, sales.message_id, 0.5);
    await sim.takeOver(sales.conversation_id, 2);
    expect(sim.conversation(sales.conversation_id)).toMatchObject({ status: 'TAKEN_OVER', takeover: { by_name: ADMIN.name } });

    const asked = await sim.say('Halo, ada update? Juga mau tanya lowongan magang', 5);
    expect(asked.conversation_id).toBe(sales.conversation_id);
    await sim.process(asked.conversation_id, asked.message_id, 5.5);
    const held = sim.conversation(sales.conversation_id);
    expect(held.messages.filter((m) => m.kind === 'assistant')).toHaveLength(1);
    expect(held.messages.find((m) => m.id === asked.message_id)!.result).toMatchObject({
      mode: 'taken_over', pic_name: null, new_matter: false, auto_reply: { status: 'SKIPPED' }, forward: { status: 'SKIPPED' },
    });
    expect(sim.contact.conversations).toHaveLength(1);

    await sim.reply(sales.conversation_id, 'Baik, saya bantu langsung.', 6);
    expect(sim.conversation(sales.conversation_id).messages.at(-1)).toMatchObject({ kind: 'agent', author: ADMIN.name, text: 'Baik, saya bantu langsung.' });

    // A customer writing does not extend the window: that is when somebody should have answered.
    const late = await sim.say('Jadi bagaimana pintunya?', 23 * HOUR);
    await sim.process(late.conversation_id, late.message_id, 23 * HOUR + 0.5);
    expect(sim.conversation(sales.conversation_id).status).toBe('TAKEN_OVER');
    await expect(sim.takeOver(sales.conversation_id, 23 * HOUR + 1)).resolves.toMatchObject({ report: { already: true } });

    await sim.advance(40 * HOUR);
    const closed = sim.conversation(sales.conversation_id);
    expect(closed.status).toBe('CLOSED');
    expect(closed.messages.find((m) => m.id === late.message_id)!.result).toMatchObject({ alert: 'takeover_unanswered', forward: { status: 'SENT' } });
    // The one staff answered is not sent again.
    expect(closed.messages.find((m) => m.id === asked.message_id)!.result!.forward.status).toBe('SKIPPED');
    expect(closed.messages.filter((m) => m.kind === 'event').map((m) => m.event!.code)).toEqual(['taken_over', 'unanswered_forwarded', 'closed']);
    assertNothingLeft();
  });

  it('starts the next conversation with the last one as background, for 30 days (item 16)', async () => {
    const { sim } = harness();
    const first = await sim.say('Butuh 120 unit pintu kamar hotel', 0);
    await sim.process(first.conversation_id, first.message_id, 0.5);
    await sim.close(first.conversation_id, 5);

    const back = await sim.say('Butuh pintu kamar hotel lagi', 29 * 24 * HOUR);
    const next = sim.conversation(back.conversation_id);
    expect(back.conversation_id).not.toBe(first.conversation_id);
    expect(next.carried).toMatchObject({ conversation_id: first.conversation_id, category: 'SALES', fields: { items: 'pintu kamar hotel', quantity: '120 unit' } });
    // Background only: the checklist of the new enquiry starts empty.
    expect(next.intake).toBeNull();
    await sim.close(back.conversation_id, 29 * 24 * HOUR + 5);

    const late = await sim.say('Halo', 61 * 24 * HOUR);
    expect(sim.conversation(late.conversation_id).carried).toBeNull();
  });

  it('closes a session by hand, handing a running intake over first, and the next message starts a new conversation', async () => {
    const { sim, assertNothingLeft } = harness();
    const sales = await sim.say('Butuh 120 unit pintu kamar hotel', 0);
    await sim.process(sales.conversation_id, sales.message_id, 0.5);
    await sim.close(sales.conversation_id, 3);
    const closed = sim.conversation(sales.conversation_id);
    expect(closed.status).toBe('CLOSED');
    expect(closed.intake?.handover_reason).toBe('staff_replied');
    expect(closed.messages.some((m) => m.kind === 'handover_line')).toBe(false);

    const next = await sim.say('Halo lagi', 4);
    expect(next.created).toBe(true);
    await expect(sim.takeOver(sales.conversation_id, 5)).rejects.toBeInstanceOf(ConflictException);
    await expect(sim.reply(next.conversation_id, 'Halo', 5)).rejects.toThrow('only be sent from the dashboard while the conversation is taken over');
    assertNothingLeft();
  });
});

describe('simulation input from the browser', () => {
  const pipe = new ZodBody(SimInboundSchema);
  const contact = (patch: Record<string, unknown> = {}) => ({ id: '10000000-0000-4000-8000-000000000001', name: 'Budi', number: '628000000123', conversations: [], ...patch });
  const message = (n: number) => ({ id: `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`, at: at(n), kind: 'customer', text: 'x' });
  const conversation = (n: number, messages: unknown[] = []) => ({ id: `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`, status: 'AI_ACTIVE', started_at: at(n), messages });

  it('accepts a well-formed snapshot and drops keys it does not know', () => {
    const parsed = pipe.transform({ contact: { ...contact(), secret: 'x' }, text: 'Halo', at: at(0) });
    expect(parsed.contact).not.toHaveProperty('secret');
  });

  it.each([
    ['an empty message', { contact: contact(), text: '   ', at: at(0) }],
    ['a message over 4096 characters', { contact: contact(), text: 'x'.repeat(4097), at: at(0) }],
    ['a number with letters', { contact: contact({ number: '62abc' }), text: 'Halo', at: at(0) }],
    ['too many conversations', { contact: contact({ conversations: Array.from({ length: 31 }, (_, n) => conversation(n)) }), text: 'Halo', at: at(0) }],
    ['too many messages in all', { contact: contact({ conversations: [0, 1, 2].map((c) => conversation(c, Array.from({ length: 101 }, (_, n) => message(c * 1000 + n)))) }), text: 'Halo', at: at(0) }],
    ['a doctored intake', { contact: contact({ conversations: [{ ...conversation(1), intake: { scope: 'short', fields: {}, asked_turns: 500, started_at: at(0), updated_at: at(0) } }] }), text: 'Halo', at: at(0) }],
    ['an unknown status', { contact: contact({ conversations: [{ ...conversation(1), status: 'DELETED' }] }), text: 'Halo', at: at(0) }],
  ])('refuses %s with a 400', (_name, body) => {
    expect(() => pipe.transform(body)).toThrow(BadRequestException);
  });
});

describe('what the simulation can reach', () => {
  it('holds no database, queue, gateway, mailer or forwarder — only the orchestrator, the intake policy, wording and the read-only PIC chain', () => {
    // What it imports and what its constructor takes; the prose may name the classes it mirrors.
    const full = readFileSync(resolve(__dirname, 'playground-simulation.service.ts'), 'utf8');
    const source = [
      ...full.matchAll(/^import[\s\S]*?from '[^']+';$/gm),
      ...full.matchAll(/constructor\(([\s\S]*?)\) \{\}/g),
    ].map((match) => match[0]).join('\n');
    expect(source).toContain('private readonly orchestrator: OrchestratorService');
    for (const forbidden of ['DatabaseService', 'GatewayClientService', 'MailerService', 'PicForwardingService', 'InjectQueue', 'bullmq', 'ChannelMessageService', 'ConversationSessionService']) {
      expect(source).not.toMatch(new RegExp(`\\b${forbidden}\\b`));
    }
    const preview = readFileSync(resolve(__dirname, '../pic/pic-forward-preview.service.ts'), 'utf8');
    expect(preview).not.toMatch(/MailerService|DatabaseService|\.record\(|forwardToCategory/);
  });
});
