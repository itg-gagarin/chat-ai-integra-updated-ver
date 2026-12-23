import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CategoryClassification } from '@integra/shared';
import { DEFAULT_EMAIL_RULES, EmailRulesSchema, emailLanguage, emailQuestions, parseEmailRules, replyCopies, useEmailRules, type EmailRules } from '../email/email-rules';
import { bareReply, emailReplyProblems, fixedReply } from '../email/email-wording';
import { SalesIntakeService, type IntakeState } from '../intake/sales-intake.service';
import { runWithContext } from '../observability/request-context';
import { AUDIT_CHECKLIST } from '../rules/report-setup';
import { PromptService } from '../prompt/prompt.service';
import { RuleFileLoaderService } from '../rules/rule-file-loader.service';
import { RuleSourceAdapterService } from '../rules/rule-source-adapter.service';
import { CategoryRouterService } from './category-router.service';
import { EmailTurnService } from './email-turn.service';
import { OrchestratorService } from './orchestrator.service';
import { OutputValidatorService } from './output-validator.service';

const EVERYTHING = { items: 'pintu', material: 'jati', volume_containers: '2', certification: 'tidak ada', export_market: 'Jepang', moq: '200', lead_time: '8 minggu' };

describe('answering an email', () => {
  let policies: Map<string, unknown>;
  beforeAll(async () => {
    const adapter = new RuleSourceAdapterService();
    policies = new Map((await new RuleFileLoaderService().load(resolve(__dirname, '../../../../rule'))).map((file) => adapter.adapt(file)).map((source) => [source.metadata.kind, source.rawDocument]));
  });
  afterEach(() => { useEmailRules(null); });

  const classified = (patch: Partial<CategoryClassification> = {}): CategoryClassification => ({
    category: 'SALES', language: 'en', confidence: 'high', has_cv: false, needs_manual_review: false, summary: 'Doors', others_reason: null, flags: [],
    is_complaint: false, product_category: null, product_confidence: 'unknown', product_reason: '', ...patch,
  });
  const state = (patch: Partial<IntakeState> = {}): IntakeState => ({
    channel: 'email', list: 'SALES', scope: 'short', fields: { items: 'doors' }, asked_turns: 1, started_at: '2026-12-22T00:00:00Z', updated_at: '2026-12-22T00:00:00Z', ...patch,
  });

  function setup(options: {
    classification?: Partial<CategoryClassification>; read?: Record<string, unknown> | Error; reply?: string | Error; intake?: IntakeState; status?: string; desks?: string[]; matter?: unknown; own?: Record<string, unknown>;
  } = {}) {
    const desks = options.desks ?? ['SALES', 'SUPPLIER', 'HR', 'JOB', 'EXIM', 'OTHERS', ...Object.keys(options.own ?? {})];
    const pic = (key: string) => desks.includes(key) ? { id: `pic-${key}`, category: key, routing_key: key, name: `Staf ${key}`, wa_number: '628000000001', email: `${key.toLowerCase()}@integra.test`, source: 'database' } : null;
    const registry = {
      resolveByKey: vi.fn(async (key: string) => pic(key)), resolveChainByKey: vi.fn(async (key: string) => [pic(key)].filter(Boolean)),
      isConfidential: async () => false, findById: async () => null, list: async () => [{ name: 'Clarissa Tan' }],
    };
    const rules = { getPolicy: (kind: string) => {
      const document = structuredClone(policies.get(kind)) as never;
      const lists = Object.keys(options.own ?? {});
      if (lists.length && kind === 'SALES_INTAKE') (document as { sales_intake: Record<string, unknown> }).sales_intake.checklists = options.own;
      if (lists.includes('INTERNAL_AUDIT') && kind === 'CATEGORY_POLICY') {
        const { categories } = document as { categories: { output: { category: string[] }; definitions: Record<string, unknown> } };
        categories.output.category.push('INTERNAL_AUDIT');
        categories.definitions.INTERNAL_AUDIT = { label: 'Internal audit', active: true };
      }
      if (lists.length && kind === 'EXECUTABLE') {
        const routing = (document as { routing: { rules: Array<Record<string, unknown>> } }).routing;
        const hr = routing.rules.find((entry) => entry.category === 'HR')!;
        for (const category of lists) {
          const rule = { ...structuredClone(hr), id: category.toLowerCase(), category, auto_reply: true, forward: { enabled: true, pic_category: category } };
          const at = routing.rules.findIndex((entry) => entry.category === category);
          if (at >= 0) routing.rules[at] = rule; else routing.rules.push(rule);
        }
      }
      return document;
    } };
    const llm = {
      chat: vi.fn(async (_messages: Array<{ content: string }>) => { if (options.reply instanceof Error) throw options.reply; return { content: options.reply ?? 'Thank you for your enquiry. Could you please share the rest?', model: 'm' }; }),
      structuredChat: vi.fn(async (_messages: Array<{ content: string }>, parse: (value: unknown) => unknown) => {
        if (options.read instanceof Error) throw options.read;
        return { content: parse(options.read ?? { fields: {}, buyer_cannot_answer: false, buyer_request: null }) };
      }),
    };
    const router = new CategoryRouterService(registry as never, rules as never);
    const intake = new SalesIntakeService(llm as never, rules as never);
    const prompts = new PromptService(rules as never);
    const output = new OutputValidatorService();
    const service = new OrchestratorService(
      { classifyMessage: async () => classified(options.classification), classifyProduct: async () => ({ product_category: null, product_confidence: 'unknown', product_reason: '' }) } as never,
      router, llm as never, prompts, output, undefined, intake, undefined, new EmailTurnService(intake, router, llm as never, prompts, output),
    );
    const session = options.intake || options.status ? { conversation_id: 'c', status: options.status ?? 'INTAKE', intake: options.intake ?? null, matter: options.matter ?? null, last_message_at: null } : null;
    const process = (message = 'We need doors.', channel: string | undefined = 'email') => runWithContext({ correlation_id: 'test-0001', channel }, () => service.process({ message, session: session as never }));
    return { process, llm };
  }

  it('asks for everything still missing in one mail, and forwards nothing yet', async () => {
    const { process, llm } = setup({ read: { fields: { items: 'doors', material: 'teak' }, buyer_cannot_answer: false } });
    const result = await process();
    expect(result.conversation).toMatchObject({ mode: 'intake_ask', intake_state: { channel: 'email', list: 'SALES', asked_turns: 1, fields: { items: 'doors', material: 'teak' } } });
    expect(result.plan.forward.send).toBe(false);
    expect(result.plan.auto_reply).toMatchObject({ send: true, generated: true, includes_pic_contact: false });
    const prompt = llm.chat.mock.calls[0]![0].map((entry) => entry.content).join('\n');
    const needed = prompt.split('STILL NEEDED:')[1]!.split('ALREADY KNOWN')[0]!;
    expect(needed.match(/^- /gm)).toHaveLength(5);
    expect(needed).toContain('minimum order quantity');
    expect(needed).not.toContain('wood species');
    expect(prompt).toContain('Sales Support Team');
  });

  it('forwards once nothing is missing', async () => {
    const result = await setup({ read: { fields: EVERYTHING }, reply: 'Thank you, everything is now with our team, who will follow up.' }).process();
    expect(result.conversation).toMatchObject({ mode: 'handover', handover_reason: 'complete' });
    expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-SALES', summary: expect.stringContaining('7/7 terisi, lengkap') });
  });

  it('forwards with the last answer it may give, whatever is missing, with the files of the earlier mail', async () => {
    const result = await setup({ intake: state({ asked_turns: 2 }) }).process();
    expect(result.conversation).toMatchObject({ mode: 'handover', handover_reason: 'max_turns', earlier_attachments: true, intake_state: { asked_turns: 3 } });
    expect(result.plan).toMatchObject({ auto_reply: { send: true, reason: 'email_ask' }, forward: { send: true } });
    useEmailRules({ ...DEFAULT_EMAIL_RULES, max_replies: 5 });
    expect((await setup({ intake: state({ asked_turns: 2 }) }).process()).conversation.mode).toBe('intake_ask');
  });

  it('answers Indonesian mail in Indonesian and every other language in English', async () => {
    const wrong = { reply: new Error('down') };
    expect((await setup({ ...wrong, classification: { language: 'id' } }).process()).plan.auto_reply).toMatchObject({ language: 'id', text: expect.stringContaining('mohon informasikan') });
    const chinese = await setup({ ...wrong, classification: { language: 'zh' } }).process();
    expect(chinese.plan.auto_reply).toMatchObject({ language: 'en', text: expect.stringContaining('could you please share') });
    expect(chinese.classification.language).toBe('zh');
    expect(emailLanguage('id', { ...DEFAULT_EMAIL_RULES, language: 'en' })).toBe('en');
  });

  it('answers a supplier once with every question, and forwards the offer at once', async () => {
    const result = await setup({ classification: { category: 'SUPPLIER' }, read: { fields: { company: 'PT Kayu' } }, reply: new Error('down') }).process();
    expect(result.conversation).toMatchObject({ mode: 'handover', handover_reason: 'forwarded_now' });
    expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-SUPPLIER', summary: expect.stringContaining('1/5 terisi') });
    expect(result.plan.auto_reply.text).toContain('your minimum order quantity');
    expect(result.plan.auto_reply.text).not.toContain('company name');
  });

  describe("a department's own questions, set once for WhatsApp and email", () => {
    const words = (id: string) => ({ id, en: '', zh: '' });
    const own = (category: string) => ({ [category]: { enabled: true, messages: AUDIT_CHECKLIST.messages, fields: [
      { key: 'full_name', label: 'Nama lengkap', questions: words('nama sesuai KTP') }, { key: 'division', label: 'Bagian', questions: words('Bagian apa?') },
    ] } });

    it('asks them all in one mail and waits, with what the team wrote as context only', async () => {
      const { process, llm } = setup({ classification: { category: 'HR', language: 'id' }, own: own('HR'), reply: 'Terima kasih atas email Anda. Mohon informasikan nama lengkap dan bagian Anda.' });
      const result = await process();
      expect(result.conversation).toMatchObject({ mode: 'intake_ask', intake_state: { list: 'HR' } });
      expect(result.plan).toMatchObject({ auto_reply: { generated: true }, forward: { send: false } });
      expect(llm.chat.mock.calls[0]![0].map((entry) => entry.content).join('\n')).toContain('- Nama lengkap: nama sesuai KTP\n- Bagian: Bagian apa?');
      const failed = await setup({ classification: { category: 'HR', language: 'id' }, own: own('HR'), reply: new Error('down') }).process();
      expect(failed.plan.auto_reply.text).toContain('mohon informasikan Nama lengkap dan Bagian.');
      expect(failed.plan.auto_reply.text).not.toContain('KTP');
    });

    it('leaves a department alone that has email questions of its own', async () => {
      const result = await setup({ classification: { category: 'SUPPLIER' }, own: own('SUPPLIER'), reply: new Error('down') }).process();
      expect(result.plan.auto_reply.text).toContain('your pricing structure');
      expect(result.plan.forward.send).toBe(true);
    });

    const audit = { INTERNAL_AUDIT: AUDIT_CHECKLIST };
    const report = { category: 'INTERNAL_AUDIT' as never, language: 'id' as const, flags: ['misconduct_report'] as never, report_type: 'fraud' as const };
    const good = 'Terima kasih sudah mempercayakan laporan ini kepada kami. Laporan Anda sudah kami terima dan ada pada tim terkait. Bila Anda tahu, dari departemen mana orang yang dilaporkan, dan di mana kejadiannya?';

    it('forwards a report at once and asks what it left out in the same answer', async () => {
      const { process, llm } = setup({ classification: report, own: audit, read: { fields: { reported_person: 'Budi' } }, reply: good });
      const result = await process('Budi menerima suap');
      expect(result.plan.forward).toMatchObject({ send: true, pic_id: 'pic-INTERNAL_AUDIT', summary: expect.stringContaining('- Siapa yang dilaporkan: Budi') });
      expect(result.plan.auto_reply).toMatchObject({ send: true, generated: true, text: good, includes_pic_contact: false });
      const prompt = llm.chat.mock.calls[0]![0].map((entry) => entry.content).join('\n');
      expect(prompt).toContain('- Dari departemen mana?\n- Di mana kejadiannya?');
      expect(prompt).not.toContain('- Siapa yang dilaporkan?');
    });

    it('sends the approved text with the questions when the answer names somebody or leaves one out', async () => {
      for (const reply of [good.replace('orang yang dilaporkan', 'Budi'), 'Terima kasih, laporan Anda sudah kami terima. Dari departemen mana?', new Error('down')]) {
        const result = await setup({ classification: report, own: audit, read: { fields: { reported_person: 'budi' } }, reply }).process('budi menerima suap');
        expect(result.plan.forward.send).toBe(true);
        expect(result.plan.auto_reply.generated).toBe(false);
        expect(result.plan.auto_reply.text).toMatch(/pertanyaan berikut\. Dari departemen mana\? Di mana kejadiannya\?$/);
      }
    });

    it('asks nothing of other mail to Internal Audit, nor of a report that says it all', async () => {
      const plain = await setup({ classification: { ...report, flags: [], report_type: null }, own: audit, reply: new Error('down') }).process('Kapan audit?');
      expect(plain.plan).toMatchObject({ forward: { send: true }, auto_reply: { text: expect.not.stringContaining('?') } });
      const full = await setup({ classification: report, own: audit, read: { fields: { reported_person: 'Budi', reported_department: 'Gudang', incident_location: 'Gudang 2' } }, reply: new Error('down') }).process();
      expect(full.plan).toMatchObject({ forward: { send: true }, auto_reply: { send: true, text: expect.not.stringContaining('?') } });
    });
  });

  it('acknowledges HR mail without a question, and gives an applicant the careers link', async () => {
    const hr = await setup({ classification: { category: 'HR' }, reply: 'Thank you. Which employee is this about?' }).process();
    expect(hr).toMatchObject({ conversation: { mode: 'single_shot', intake_state: null }, plan: { forward: { send: true }, auto_reply: { send: true, generated: false } }, validation: { errors: ['unexpected_question'] } });
    expect(hr.plan.auto_reply.text).not.toContain('?');
    const job = await setup({ classification: { category: 'JOB' }, reply: 'Thank you for your interest in joining us.' }).process();
    expect(job.plan.auto_reply).toMatchObject({ generated: false, text: expect.stringContaining('https://') });
  });

  it('meets a complaint with its own questions once, and a person at the same time', async () => {
    const result = await setup({ classification: { is_complaint: true }, intake: state(), reply: new Error('down') }).process();
    expect(result.conversation).toMatchObject({ mode: 'handover', intake_state: { list: 'COMPLAINT' } });
    expect(result.plan.forward.send).toBe(true);
    expect(result.plan.auto_reply.text).toContain('the PO number');
  });

  it('asks nothing when a warning label says a person should read it', async () => {
    const { process } = setup({ classification: { flags: ['human_requested'] }, reply: 'We will pass this on. Which item is it?' });
    const result = await process();
    expect(result.conversation).toMatchObject({ mode: 'handover', handover_reason: 'human_requested' });
    expect(result.plan).toMatchObject({ forward: { send: true }, auto_reply: { reason: 'email_holding', generated: false } });
    expect(result.plan.auto_reply.text).not.toContain('?');
  });

  it('stays silent and keeps waiting when a customer only says thanks', async () => {
    const result = await setup({ intake: state(), classification: { category: 'OTHERS', others_reason: 'greeting' } }).process('Thanks, will revert.');
    expect(result.plan).toMatchObject({ auto_reply: { send: false }, forward: { send: false } });
    expect(result.conversation.mode).toBe('relay');
  });

  it('sends what follows a handover to the PIC without a word', async () => {
    const matter = { category: 'SALES', routing_key: 'SALES', pic_id: 'pic-SALES', pic_name: 'Staf SALES', handed_over_at: '2026-12-22T00:00:00Z' };
    const result = await setup({ status: 'HANDED_OVER', matter, intake: state({ handover_reason: 'complete' }) }).process();
    expect(result.plan).toMatchObject({ auto_reply: { send: false }, forward: { send: true } });
  });

  it('gives a project to its own desk from the first mail, and to Sales while nobody is on that desk', async () => {
    const read = { fields: { items: 'beds' }, is_project: true };
    const staffed = await setup({ read, desks: ['SALES', 'SALES_PROJECT'] }).process();
    expect(staffed.route).toMatchObject({ routing_key: 'SALES_PROJECT', pic: { id: 'pic-SALES_PROJECT' } });
    expect(staffed.conversation.intake_state).toMatchObject({ project: true });
    expect((await setup({ read }).process()).route).toMatchObject({ routing_key: 'SALES_PROJECT', pic: { id: 'pic-SALES' } });
    // It stays a project when the next mail does not say so again.
    expect((await setup({ intake: state({ project: true }), desks: ['SALES', 'SALES_PROJECT'] }).process()).route.routing_key).toBe('SALES_PROJECT');
  });

  it('sends a mail nobody can place to a person instead of asking, and leaves spam alone', async () => {
    const unclear = await setup({ classification: { category: 'OTHERS', others_reason: 'unclear', confidence: 'low' } }).process();
    expect(unclear.plan).toMatchObject({ forward: { send: true, pic_id: 'pic-OTHERS' }, auto_reply: { text: expect.not.stringContaining('?') } });
    const spam = await setup({ classification: { category: 'OTHERS', others_reason: 'spam' } }).process();
    expect(spam.plan).toMatchObject({ forward: { send: false }, auto_reply: { send: false } });
  });

  it('asks nothing again when the mail could not be read, and lets a person have it', async () => {
    const result = await setup({ read: new Error('down'), reply: new Error('down') }).process();
    expect(result.plan.forward.send).toBe(true);
    expect(result.plan.auto_reply.text).not.toContain('?');
  });

  it('leaves WhatsApp to its own rules', async () => {
    const result = await setup({}).process('We need doors.', 'whatsapp');
    expect(result.conversation.intake_state?.channel).toBeUndefined();
  });
});

describe('email rules', () => {
  afterEach(() => { useEmailRules(null); });

  it('ships valid, and falls back whole when what is stored cannot be read', () => {
    expect(EmailRulesSchema.parse(DEFAULT_EMAIL_RULES)).toEqual(DEFAULT_EMAIL_RULES);
    expect(parseEmailRules({ max_replies: 99 })).toBe(DEFAULT_EMAIL_RULES);
    expect(parseEmailRules({ max_replies: 2 })).toMatchObject({ max_replies: 2, categories: DEFAULT_EMAIL_RULES.categories });
    const twice = structuredClone(DEFAULT_EMAIL_RULES) as EmailRules;
    twice.categories.SALES!.questions[1]!.key = 'items';
    expect(EmailRulesSchema.safeParse(twice).success).toBe(false);
  });

  it('asks only what is switched on', () => {
    const rules = structuredClone(DEFAULT_EMAIL_RULES) as EmailRules;
    rules.categories.SALES!.questions[0]!.on = false;
    expect(emailQuestions('SALES', rules).map((entry) => entry.key)).not.toContain('items');
    expect(emailQuestions('EXIM', rules)).toEqual([]);
  });

  it('copies in the team, the PIC and everyone always copied, never the customer, and nobody on a confidential one', () => {
    const rules = structuredClone(DEFAULT_EMAIL_RULES) as EmailRules;
    rules.cc = ['arsip@integra.test'];
    rules.project.cc = ['proyek@integra.test'];
    rules.categories.SALES!.cc = ['sales@integra.test', 'info@integra.test'];
    const input = { category: 'SALES', routing_key: 'SALES', pic_email: 'Sari@Integra.test', confidential: false, except: ['budi@maju.test', 'info@integra.test'] };
    expect(replyCopies(input, rules)).toEqual(['sales@integra.test', 'sari@integra.test', 'arsip@integra.test']);
    expect(replyCopies({ ...input, routing_key: 'SALES_PROJECT' }, rules)).toEqual(['proyek@integra.test', 'sari@integra.test', 'arsip@integra.test']);
    expect(replyCopies({ ...input, confidential: true }, rules)).toEqual([]);
    rules.categories.SALES!.cc_pic = false;
    expect(replyCopies(input, rules)).toEqual(['sales@integra.test', 'arsip@integra.test']);
  });
});

describe('the wording of an email', () => {
  const ask = DEFAULT_EMAIL_RULES.categories.SALES!.questions;
  it('drops the greeting and signature a model writes anyway, and nothing else', () => {
    expect(bareReply('Dear Budi,\n\nThank you.\n\nBest regards,\nSales')).toBe('Thank you.');
    expect(bareReply('Hello, thank you for writing. Could you share the size?\nWe will check.')).toContain('Hello, thank you');
    expect(bareReply('Thank you for the drawing. We have it.')).toBe('Thank you for the drawing. We have it.');
  });
  it('refuses what an answer may not hold', () => {
    const check = (text: string, patch = {}) => emailReplyProblems(text, { task: 'ask', ask, message: 'Halo Clarissa', link: null, ...patch }, ['Clarissa Tan']);
    expect(check('Thank you. Could you please share the material?')).toEqual([]);
    expect(check('Could you call +62 812 0000 0001 please?')).toContain('contains_phone_number');
    expect(check('Could you write to sales@integra.test please?')).toContain('contains_email');
    expect(check('Could you see https://x.test please?')).toContain('contains_url');
    expect(check('Could you share:\n- material\n- volume')).toContain('contains_list');
    expect(check('It costs USD 200, could you confirm?')).toContain('contains_price');
    expect(check('Your message was cut off, could you please share it?')).toContain('calls_message_incomplete');
    expect(check('Could you please ask Clarissa Tan about it?')).toContain('names_a_pic');
    expect(check('Thank you, we have received your message.')).toContain('missing_question');
  });
  it('has a fixed text for every case, in both languages, that passes the same checks', () => {
    for (const language of ['id', 'en'] as const) for (const first of [true, false]) for (const task of ['ask', 'close', 'complaint', 'holding'] as const) {
      const wanted = task === 'ask' || task === 'complaint' ? ask : [];
      const text = fixedReply({ language, task, ask: wanted, first });
      expect(emailReplyProblems(text, { task, ask: wanted, message: '' })).toEqual([]);
      expect(new OutputValidatorService().process(text, { expectedLanguage: language, maxLength: 1200 }).errors).toEqual([]);
    }
  });
});
