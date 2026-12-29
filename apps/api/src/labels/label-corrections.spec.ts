import 'reflect-metadata';
import { BadRequestException, ForbiddenException, NotFoundException, type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { CONVERSATION_ACTION_ROLES, LABEL_MESSAGE_ROLES, MANUAL_LABEL_ROLES, type AdminRole } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ConversationHistoryService, buildThread, type ConversationRow, type MessageRow } from '../channels/conversation-history.service';
import { conversationCategoryJoins } from '../reporting/conversation-category.sql';
import { conversationFactsCte } from '../reporting/conversation-facts.sql';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { LabelCorrectionsController } from './label-corrections.controller';
import { LabelCorrectionsModule } from './label-corrections.module';
import { LabelCorrectionSchema, LabelCorrectionsService, type LabelActor } from './label-corrections.service';

/**
 * Manual labels, Tahap A (docs/MANUAL-LABELING-PLAN.md §3.6). The database is an in-memory model
 * of the three tables the service touches; nothing reaches a gateway, a mailbox or a queue.
 */

const CONVERSATION = '11111111-1111-4111-8111-111111111111';
const MESSAGE = '22222222-2222-4222-8222-222222222222';
const MERGED = '33333333-3333-4333-8333-333333333333';
const ACTOR: LabelActor = { id: '44444444-4444-4444-8444-444444444444', email: 'sari@example.test', name: 'Sari', role: 'SUPER_ADMIN' };

interface Categorization {
  category: string; others_reason: string | null; product_category: string | null; confidence: string;
  label_source: string; needs_manual_review: boolean; language: string | null;
}

interface Correction {
  id: string; inbound_message_id: string; message_text: string;
  ai_category: string; ai_others_reason: string | null; ai_product_category: string | null; ai_confidence: string;
  ai_label_source: string; ai_needs_manual_review: boolean;
  human_category: string; human_others_reason: string | null; human_product_category: string | null; note: string | null;
  created_by: string; created_by_email: string; created_by_name: string;
  superseded_by: string | null; undone_at: string | null; status: string;
}

/** OTHERS / unclear at low confidence, in review: the kind of label a person corrects. */
const aiLabel = (patch: Partial<Categorization> = {}): Categorization => ({
  category: 'OTHERS', others_reason: 'unclear', product_category: null, confidence: 'low',
  label_source: 'classifier', needs_manual_review: true, language: 'id', ...patch,
});

function model(options: {
  message?: { direction: string; role: string; processed_in_message_id: string | null } | null;
  categorization?: Categorization | null;
  closed?: boolean;
  burst?: Array<{ id: string; created_at: string; message_type: string; content: unknown }>;
} = {}) {
  const message = options.message === undefined ? { direction: 'INBOUND', role: 'USER', processed_in_message_id: MESSAGE } : options.message;
  const state = {
    categorization: options.categorization === undefined ? aiLabel() : options.categorization,
    corrections: [] as Correction[],
  };
  const statements: string[] = [];
  const active = () => state.corrections.find((row) => row.inbound_message_id === MESSAGE && !row.superseded_by && !row.undone_at);

  const run = vi.fn(async (sql: string, values: unknown[] = []) => {
    statements.push(sql);
    const v = values;
    if (sql.includes('FROM conversation_messages WHERE id = $1 AND conversation_id = $2')) {
      return { rows: message && v[0] === MESSAGE && v[1] === CONVERSATION ? [{ id: MESSAGE, ...message }] : [] };
    }
    if (sql.includes('FROM message_categorizations WHERE inbound_message_id = $1 FOR UPDATE')) {
      return { rows: state.categorization ? [{ ...state.categorization }] : [] };
    }
    if (sql.includes('FROM label_corrections lc WHERE lc.inbound_message_id = $1')) {
      const row = active();
      return { rows: row ? [{ ...row }] : [] };
    }
    if (sql.includes('AS closed')) return { rows: [{ closed: options.closed ?? false }] };
    if (sql.includes('(id = $1 OR processed_in_message_id = $1)')) {
      return { rows: options.burst ?? [{ id: MESSAGE, created_at: '2026-11-04T03:00:00Z', message_type: 'text', content: { type: 'text', text: 'halo' } }] };
    }
    if (sql.includes('UPDATE label_corrections SET superseded_by')) {
      state.corrections.find((row) => row.id === v[0])!.superseded_by = String(v[1]);
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('UPDATE label_corrections SET undone_at')) {
      state.corrections.find((row) => row.id === v[0])!.undone_at = '2026-11-04T04:00:00Z';
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO label_corrections')) {
      if (active()) throw new Error('duplicate key value violates unique constraint "label_corrections_one_active_idx"');
      state.corrections.push({
        id: String(v[0]), inbound_message_id: String(v[1]), message_text: String(v[3]),
        ai_category: String(v[5]), ai_others_reason: v[6] as string | null, ai_product_category: v[7] as string | null,
        ai_confidence: String(v[8]), ai_label_source: String(v[9]), ai_needs_manual_review: Boolean(v[10]),
        human_category: String(v[11]), human_others_reason: v[12] as string | null, human_product_category: v[13] as string | null,
        note: v[14] as string | null, created_by: String(v[15]), created_by_email: String(v[16]), created_by_name: String(v[17]),
        superseded_by: null, undone_at: null, status: 'pending',
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("label_source = 'manual'\n         WHERE inbound_message_id = $1")) {
      state.categorization = {
        ...state.categorization!, category: String(v[1]), others_reason: v[2] as string | null, product_category: v[3] as string | null,
        confidence: 'high', needs_manual_review: false, label_source: 'manual',
      };
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('confidence = $5, label_source = $6, needs_manual_review = $7')) {
      state.categorization = {
        ...state.categorization!, category: String(v[1]), others_reason: v[2] as string | null, product_category: v[3] as string | null,
        confidence: String(v[4]), label_source: String(v[5]), needs_manual_review: Boolean(v[6]),
      };
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('SELECT mc.category, mc.others_reason, mc.product_category, mc.label_source')) {
      const row = state.categorization?.label_source === 'manual' ? active() : undefined;
      return {
        rows: state.categorization ? [{
          ...state.categorization,
          correction_id: row?.id ?? null, correction_status: row?.status ?? null, correction_note: row?.note ?? null,
          labelled_at: row ? '2026-11-04T03:30:00Z' : null, labelled_by_id: row?.created_by ?? null,
          labelled_by_name: row?.created_by_name ?? null, labelled_by_email: row?.created_by_email ?? null,
          ai_category: row?.ai_category ?? null, ai_others_reason: row?.ai_others_reason ?? null,
          ai_product_category: row?.ai_product_category ?? null, ai_confidence: row?.ai_confidence ?? null,
          ai_label_source: row?.ai_label_source ?? null,
        }] : [],
      };
    }
    throw new Error(`unexpected statement: ${sql}`);
  });

  const database = {
    query: run,
    transaction: vi.fn(async (work: (client: { query: typeof run }) => Promise<unknown>) => work({ query: run })),
  };
  return { database, state, statements };
}

const products = {
  allGroups: () => [
    { code: 'DOORS', label: 'Doors', active: true },
    { code: 'FLOORING', label: 'Flooring', active: true },
    { code: 'OLD_LINE', label: 'Old line', active: false },
  ],
};

const serviceFor = (harness: ReturnType<typeof model>) => new LabelCorrectionsService(harness.database as never, products as never);
const parse = (body: unknown) => LabelCorrectionSchema.parse(body);

describe('the label body', () => {
  const pipe = new ZodBody(LabelCorrectionSchema);

  it('accepts a category from MESSAGE_CATEGORIES with its optional fields', () => {
    expect(pipe.transform({ category: 'SALES', product_category: 'DOORS', note: '  asked for a quotation  ' }))
      .toEqual({ category: 'SALES', product_category: 'DOORS', note: 'asked for a quotation' });
  });

  it('requires a reason from the existing list for OTHERS, and only for OTHERS', () => {
    expect(() => pipe.transform({ category: 'OTHERS' })).toThrow(BadRequestException);
    expect(() => pipe.transform({ category: 'OTHERS', others_reason: 'not_a_reason' })).toThrow(BadRequestException);
    expect(() => pipe.transform({ category: 'SUPPLIER', others_reason: 'spam' })).toThrow(BadRequestException);
    expect(pipe.transform({ category: 'OTHERS', others_reason: 'spam' })).toMatchObject({ category: 'OTHERS', others_reason: 'spam' });
  });

  it('allows a product group only on SALES', () => {
    expect(() => pipe.transform({ category: 'HR', product_category: 'DOORS' })).toThrow(BadRequestException);
  });

  it('refuses a malformed category and a note over 500 characters', () => {
    expect(() => pipe.transform({ category: 'not a code' })).toThrow(BadRequestException);
    expect(() => pipe.transform({ category: 'HR', note: 'x'.repeat(501) })).toThrow(BadRequestException);
    expect(pipe.transform({ category: 'HR', note: 'x'.repeat(500) })).toMatchObject({ category: 'HR' });
  });

  it('reads blank optional fields as absent', () => {
    expect(pipe.transform({ category: 'JOB', others_reason: '', product_category: ' ', note: '' }))
      .toEqual({ category: 'JOB', others_reason: null, product_category: null, note: null });
  });
});

describe('LabelCorrectionsService.label', () => {
  it('copies the AI label into label_corrections and puts the human label on the categorization', async () => {
    const harness = model();
    const result = await serviceFor(harness).label(CONVERSATION, MESSAGE, parse({ category: 'SALES', product_category: 'DOORS', note: 'wants doors' }), ACTOR);

    expect(harness.state.corrections).toHaveLength(1);
    expect(harness.state.corrections[0]).toMatchObject({
      ai_category: 'OTHERS', ai_others_reason: 'unclear', ai_product_category: null, ai_confidence: 'low',
      ai_label_source: 'classifier', ai_needs_manual_review: true,
      human_category: 'SALES', human_others_reason: null, human_product_category: 'DOORS', note: 'wants doors',
      created_by: ACTOR.id, created_by_email: 'sari@example.test', created_by_name: 'Sari', status: 'pending',
    });
    expect(harness.state.categorization).toMatchObject({
      category: 'SALES', others_reason: null, product_category: 'DOORS', confidence: 'high', label_source: 'manual', needs_manual_review: false,
    });
    expect(result).toMatchObject({
      message_id: MESSAGE, category: 'SALES', label_source: 'manual',
      manual_label: {
        status: 'pending', note: 'wants doors', labelled_by: { name: 'Sari', email: 'sari@example.test' },
        ai: { category: 'OTHERS', others_reason: 'unclear', product_category: null, confidence: 'low', label_source: 'classifier' },
      },
    });
  });

  it('stores the classified burst text with phone numbers, emails and links masked', async () => {
    const harness = model({
      burst: [
        { id: MERGED, created_at: '2026-11-04T03:00:00Z', message_type: 'text', content: { type: 'text', text: 'Halo, saya Budi 0812 0000 0001' } },
        { id: MESSAGE, created_at: '2026-11-04T03:00:05Z', message_type: 'text', content: { type: 'text', text: 'email budi@example.test, katalog https://example.test/k' } },
      ],
    });
    await serviceFor(harness).label(CONVERSATION, MESSAGE, parse({ category: 'SALES' }), ACTOR);
    expect(harness.state.corrections[0]!.message_text).toBe('Halo, saya Budi [phone]\nemail [email], katalog [link]');
  });

  it('answers 404 for a message that is not in this conversation', async () => {
    const harness = model({ message: null });
    await expect(serviceFor(harness).label(CONVERSATION, MESSAGE, parse({ category: 'HR' }), ACTOR)).rejects.toBeInstanceOf(NotFoundException);
    expect(harness.state.corrections).toHaveLength(0);
  });

  it('refuses a message that is not the customer\'s', async () => {
    const harness = model({ message: { direction: 'OUTBOUND', role: 'ASSISTANT', processed_in_message_id: null } });
    await expect(serviceFor(harness).label(CONVERSATION, MESSAGE, parse({ category: 'HR' }), ACTOR)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a burst message that is not the anchor, and points at the message that carries the label', async () => {
    const harness = model({ message: { direction: 'INBOUND', role: 'USER', processed_in_message_id: MERGED }, categorization: null });
    await expect(serviceFor(harness).label(CONVERSATION, MESSAGE, parse({ category: 'HR' }), ACTOR))
      .rejects.toThrow(/classified together with a later message/);
  });

  it('refuses a message that has not been classified yet', async () => {
    const harness = model({ message: { direction: 'INBOUND', role: 'USER', processed_in_message_id: null }, categorization: null });
    await expect(serviceFor(harness).label(CONVERSATION, MESSAGE, parse({ category: 'HR' }), ACTOR)).rejects.toThrow(/not been classified/);
  });

  it('accepts only an active product group of the live policy', async () => {
    await expect(serviceFor(model()).label(CONVERSATION, MESSAGE, parse({ category: 'SALES', product_category: 'WINDOWS' }), ACTOR))
      .rejects.toThrow(/Unknown product group WINDOWS/);
    await expect(serviceFor(model()).label(CONVERSATION, MESSAGE, parse({ category: 'SALES', product_category: 'OLD_LINE' }), ACTOR))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('lists the dialog options from the shared lists and the active product groups', () => {
    expect(serviceFor(model()).options()).toEqual({
      categories: ['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM', 'OTHERS'],
      others_reasons: ['out_of_scope', 'spam', 'greeting', 'media_no_caption', 'admin', 'unclear'],
      product_groups: [{ code: 'DOORS', label: 'Doors' }, { code: 'FLOORING', label: 'Flooring' }],
      note_max_length: 500,
    });
  });
});

describe('a second correction of the same message', () => {
  it('supersedes the first and still remembers the AI label, not the first human one', async () => {
    const harness = model();
    const service = serviceFor(harness);
    await service.label(CONVERSATION, MESSAGE, parse({ category: 'SALES' }), ACTOR);
    await service.label(CONVERSATION, MESSAGE, parse({ category: 'SUPPLIER', note: 'a vendor after all' }), ACTOR);

    const [first, second] = harness.state.corrections;
    expect(first!.superseded_by).toBe(second!.id);
    expect(second!.superseded_by).toBeNull();
    expect(second).toMatchObject({ ai_category: 'OTHERS', ai_others_reason: 'unclear', ai_confidence: 'low', human_category: 'SUPPLIER' });
    expect(harness.state.categorization).toMatchObject({ category: 'SUPPLIER', label_source: 'manual' });
    // One active correction per message.
    expect(harness.state.corrections.filter((row) => !row.superseded_by && !row.undone_at)).toHaveLength(1);
  });

  it('retires the old row before the new one is written, so the one-active index never sees two', async () => {
    const harness = model();
    const service = serviceFor(harness);
    await service.label(CONVERSATION, MESSAGE, parse({ category: 'SALES' }), ACTOR);
    await service.label(CONVERSATION, MESSAGE, parse({ category: 'HR' }), ACTOR);
    const order = harness.statements.filter((sql) => sql.includes('superseded_by = $2') || sql.includes('INSERT INTO label_corrections'));
    expect(order.map((sql) => (sql.includes('INSERT') ? 'insert' : 'supersede'))).toEqual(['insert', 'supersede', 'insert']);
  });
});

describe('LabelCorrectionsService.undo', () => {
  it('restores the AI label exactly', async () => {
    const original = aiLabel({ category: 'SALES', others_reason: null, product_category: 'FLOORING', confidence: 'medium', label_source: 'conversation', needs_manual_review: false });
    const harness = model({ categorization: original });
    const service = serviceFor(harness);
    await service.label(CONVERSATION, MESSAGE, parse({ category: 'OTHERS', others_reason: 'spam' }), ACTOR);
    await service.label(CONVERSATION, MESSAGE, parse({ category: 'JOB' }), ACTOR);
    const result = await service.undo(CONVERSATION, MESSAGE, ACTOR);

    expect(harness.state.categorization).toEqual(original);
    expect(result).toMatchObject({ category: 'SALES', product_category: 'FLOORING', label_source: 'conversation', manual_label: null });
    expect(harness.state.corrections.filter((row) => !row.superseded_by && !row.undone_at)).toHaveLength(0);
  });

  it('answers 404 when the message has no manual label', async () => {
    await expect(serviceFor(model()).undo(CONVERSATION, MESSAGE, ACTOR)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers 404 for a message that is not in this conversation', async () => {
    await expect(serviceFor(model({ message: null })).undo(CONVERSATION, MESSAGE, ACTOR)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lets the message be labelled again afterwards, from the restored AI label', async () => {
    const harness = model();
    const service = serviceFor(harness);
    await service.label(CONVERSATION, MESSAGE, parse({ category: 'SALES' }), ACTOR);
    await service.undo(CONVERSATION, MESSAGE, ACTOR);
    await service.label(CONVERSATION, MESSAGE, parse({ category: 'HR' }), ACTOR);
    expect(harness.state.corrections[1]).toMatchObject({ ai_category: 'OTHERS', ai_others_reason: 'unclear', human_category: 'HR' });
  });
});

describe('the effect is the label only', () => {
  it('writes to label_corrections and the label columns of message_categorizations, and nothing else', async () => {
    const harness = model();
    const service = serviceFor(harness);
    await service.label(CONVERSATION, MESSAGE, parse({ category: 'SALES' }), ACTOR);
    await service.label(CONVERSATION, MESSAGE, parse({ category: 'JOB' }), ACTOR);
    await service.undo(CONVERSATION, MESSAGE, ACTOR);

    const writes = harness.statements.filter((sql) => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql));
    expect(writes.length).toBeGreaterThan(0);
    for (const sql of writes) expect(sql).toMatch(/^\s*(INSERT INTO label_corrections|UPDATE label_corrections|UPDATE message_categorizations)\b/);
    const all = harness.statements.join('\n');
    // No status, matter or routing change, no forward, no send, no new message.
    expect(all).not.toMatch(/UPDATE conversations|conversation_state|delivery_attempts|INSERT INTO conversation_messages/);
    for (const sql of harness.statements.filter((statement) => statement.startsWith('UPDATE message_categorizations') || statement.includes('UPDATE message_categorizations'))) {
      expect(sql).not.toMatch(/forward_status|auto_reply_status|pic_id|routing_key|forwarded_at|auto_replied_at/);
    }
  });

  it('has no queue, gateway or forwarding service to call', () => {
    // The service is built from the database, the policy's product groups, the example cache and the category list.
    expect(LabelCorrectionsService.length).toBe(4);
    const imports = (Reflect.getMetadata('imports', LabelCorrectionsModule) as unknown[]).map((entry) => (entry as { name?: string }).name);
    // No BullModule: nothing here can queue a job. LlmModule is for the embedding made on approval,
    // ClassifierModule for an evaluation run.
    expect(imports).toEqual(['RulesModule', 'LlmModule', 'LabelExamplesModule', 'ClassifierModule']);
  });
});

describe('who may label', () => {
  const ROLES: AdminRole[] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST', 'VIEWER'];
  const guard = new RolesGuard(new Reflector());
  const principal = (role: AdminRole): AuthPrincipal => ({
    sub: `user-${role}`, email: `${role.toLowerCase()}@integra.test`, name: role, role, iat: 0, exp: 0, iss: 'integra-ai', aud: 'integra-dashboard',
  });
  const context = (method: keyof LabelCorrectionsController, user?: AuthPrincipal) => ({
    getHandler: () => LabelCorrectionsController.prototype[method],
    getClass: () => LabelCorrectionsController,
    switchToHttp: () => ({ getRequest: () => ({ user, headers: {} }) }),
  } as unknown as ExecutionContext);
  const allows = (method: keyof LabelCorrectionsController, user?: AuthPrincipal) => {
    try { return guard.canActivate(context(method, user)); } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  };

  it('is for whoever may answer a conversation; what the AI learns stays SUPER_ADMIN only', () => {
    expect(LABEL_MESSAGE_ROLES).toEqual(CONVERSATION_ACTION_ROLES);
    expect(MANUAL_LABEL_ROLES).toEqual(['SUPER_ADMIN']);
  });

  it.each(['label', 'undo', 'options'] as const)('lets everyone but a viewer reach %s, behind AdminGuard and RolesGuard', (method) => {
    for (const role of ROLES) expect(allows(method, principal(role)), role).toBe(role !== 'VIEWER');
    expect(Reflect.getMetadata(GUARDS_METADATA, LabelCorrectionsController)).toContain(AdminGuard);
    expect(Reflect.getMetadata(GUARDS_METADATA, LabelCorrectionsController.prototype[method])).toContain(RolesGuard);
  });

  it.each(['label', 'undo', 'options'] as const)('refuses the service token on %s', (method) => {
    // AdminGuard lets x-service-token through without a user; RolesGuard then refuses it.
    expect(() => guard.canActivate(context(method, undefined))).toThrow(ForbiddenException);
  });

  it('AdminGuard passes the service token without a person, which is why RolesGuard is needed', async () => {
    const previous = process.env.AI_SERVICE_TOKEN;
    process.env.AI_SERVICE_TOKEN = 'service-token-for-tests';
    try {
      const request: { headers: Record<string, string>; user?: AuthPrincipal } = { headers: { 'x-service-token': 'service-token-for-tests' } };
      const admin = new AdminGuard({ verify: vi.fn() } as never, { activePrincipal: vi.fn() } as never);
      await expect(admin.canActivate({ switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext)).resolves.toBe(true);
      expect(request.user).toBeUndefined();
    } finally {
      process.env.AI_SERVICE_TOKEN = previous;
    }
  });

  it('lets every role read the "Manually labelled" list', () => {
    for (const role of ROLES) expect(allows('manuallyLabelled', principal(role))).toBe(true);
    expect(Reflect.getMetadata(GUARDS_METADATA, LabelCorrectionsController.prototype.manuallyLabelled)).toBeUndefined();
  });

  it('passes the signed-in person to the service as the author, only for a conversation they can see', async () => {
    const labels = { label: vi.fn().mockResolvedValue({ category: 'HR' }), undo: vi.fn().mockResolvedValue({ category: 'OTHERS' }) };
    const assertVisible = vi.fn().mockResolvedValue(undefined);
    const controller = new LabelCorrectionsController(labels as never, { assertVisible } as never);
    const user = { ...principal('ANALYST'), departments: ['SALES'] } as AuthPrincipal;
    await expect(controller.label(CONVERSATION, MESSAGE, { user }, parse({ category: 'HR' }))).resolves.toEqual({ data: { category: 'HR', visible: true } });
    expect(labels.label).toHaveBeenCalledWith(CONVERSATION, MESSAGE, { category: 'HR' }, { id: user.sub, email: user.email, name: 'ANALYST', role: 'ANALYST' });
    expect(assertVisible).toHaveBeenCalledWith(CONVERSATION, { all: false, categories: ['SALES'] });

    // The label moved it out of their department.
    assertVisible.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new NotFoundException());
    await expect(controller.label(CONVERSATION, MESSAGE, { user }, parse({ category: 'HR' }))).resolves.toEqual({ data: { category: 'HR', visible: false } });

    // Another department's conversation is not touched.
    labels.label.mockClear();
    assertVisible.mockRejectedValue(new NotFoundException());
    await expect(controller.label(CONVERSATION, MESSAGE, { user }, parse({ category: 'HR' }))).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.undo(CONVERSATION, MESSAGE, { user })).rejects.toBeInstanceOf(NotFoundException);
    expect(labels.label).not.toHaveBeenCalled();
    expect(labels.undo).not.toHaveBeenCalled();
  });

  it('keeps an approved correction and a confidential report to a super admin', async () => {
    const staff = { ...ACTOR, role: 'ANALYST' };
    const approved = model();
    await serviceFor(approved).label(CONVERSATION, MESSAGE, parse({ category: 'HR' }), staff);
    approved.state.corrections[0]!.status = 'approved';
    await expect(serviceFor(approved).undo(CONVERSATION, MESSAGE, staff)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(serviceFor(approved).label(CONVERSATION, MESSAGE, parse({ category: 'JOB' }), staff)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(serviceFor(approved).undo(CONVERSATION, MESSAGE, ACTOR)).resolves.toBeDefined();

    const report = model({ closed: true });
    await expect(serviceFor(report).label(CONVERSATION, MESSAGE, parse({ category: 'JOB' }), staff)).rejects.toThrow('confidential report');
    expect(report.state.corrections).toHaveLength(0);
    await expect(serviceFor(report).label(CONVERSATION, MESSAGE, parse({ category: 'JOB' }), ACTOR)).resolves.toMatchObject({ category: 'JOB' });
  });

  it('serves the list with the manual filter on', async () => {
    const history = { list: vi.fn().mockResolvedValue({ data: [], meta: {} }) };
    const controller = new LabelCorrectionsController({} as never, history as never);
    const request = { user: { sub: 'u-1', email: 'sales@example.test', name: 'Sales', role: 'VIEWER', departments: ['SALES'] } } as never;
    await controller.manuallyLabelled(request, undefined, '2', '50', 'budi', 'true');
    expect(history.list).toHaveBeenCalledWith({
      status: undefined, page: 2, page_size: 50, search: 'budi', review_only: true, manual_only: true,
      // The caller's departments, like the Conversations list (Tahap 2).
      scope: { all: false, categories: ['SALES'] }, reader: 'u-1',
    });
  });
});

describe('the thread shows a manual label', () => {
  const conversation: ConversationRow = {
    id: CONVERSATION, status: 'HANDED_OVER', channel: 'whatsapp', started_at: '2026-11-04T03:00:00Z', last_message_at: '2026-11-04T03:10:00Z',
    display_name: 'Budi', external_id: '628000000001',
  };
  const row = (patch: Partial<MessageRow>): MessageRow => ({
    id: MESSAGE, created_at: '2026-11-04T03:00:00Z', direction: 'INBOUND', role: 'USER', message_type: 'text',
    content: { type: 'text', text: 'halo' }, detected_language: 'id', classification: null, external_message_id: null,
    categorization_id: 'mc-1', category: 'SALES', confidence: 'high', language: 'id', has_cv: false, needs_manual_review: false,
    summary: '', others_reason: null, flags: [], is_complaint: false, routing_key: 'SALES', product_category: null,
    auto_reply_status: 'SENT', forward_status: 'SENT', classified_at: '2026-11-04T03:00:05Z', auto_replied_at: null, forwarded_at: null,
    pic_name: 'Sales Desk', pic_category: 'SALES', total_count: 1, ...patch,
  });

  it('with the AI label, who labelled it, when, and the review status', () => {
    const thread = buildThread(conversation, [row({
      label_source: 'manual', correction_id: 'lc-1', correction_status: 'pending', correction_note: 'asked for doors',
      labelled_at: new Date('2026-11-04T03:30:00Z'), labelled_by_id: ACTOR.id, labelled_by_name: 'Sari', labelled_by_email: 'sari@example.test',
      ai_category: 'OTHERS', ai_others_reason: 'unclear', ai_product_category: null, ai_confidence: 'low', ai_label_source: 'classifier',
    })], []);
    expect(thread.messages[0]!.categorization).toMatchObject({
      category: 'SALES', label_source: 'manual',
      manual_label: {
        correction_id: 'lc-1', status: 'pending', note: 'asked for doors', labelled_at: '2026-11-04T03:30:00.000Z',
        labelled_by: { id: ACTOR.id, name: 'Sari', email: 'sari@example.test' },
        ai: { category: 'OTHERS', others_reason: 'unclear', product_category: null, confidence: 'low', label_source: 'classifier' },
      },
    });
  });

  it('and nothing for a label the classifier gave', () => {
    const thread = buildThread(conversation, [row({ label_source: 'classifier' })], []);
    expect(thread.messages[0]!.categorization).toMatchObject({ label_source: 'classifier', manual_label: null });
  });
});

describe('reports and the list decide the conversation category by one rule', () => {
  const facts = conversationFactsCte('now()');
  const rule = (alias: string) => conversationCategoryJoins(alias).replace(/\s+/g, ' ');

  it('without a manual label: matter, SALES while in intake, newest business category, OTHERS', () => {
    expect(rule('wc')).toContain("WHEN NOT COALESCE(labels.corrected, false) THEN COALESCE( wc.conversation_state->'matter'->>'category', CASE WHEN wc.status = 'INTAKE' THEN COALESCE(wc.conversation_state->'intake'->>'category', 'SALES') END, business.category, 'OTHERS' )");
  });

  it('with a manual label: the matter is not trusted; newest business label, SALES while in intake, OTHERS', () => {
    expect(rule('wc')).toMatch(/ELSE COALESCE\( business\.category, CASE WHEN wc\.status = 'INTAKE' THEN COALESCE\(wc\.conversation_state->'intake'->>'category', 'SALES'\) END, 'OTHERS' \) END AS category/);
    expect(rule('wc')).toContain("bool_or(lx.label_source = 'manual') AS manual");
    // The newest business category among the current labels, by arrival order.
    expect(rule('wc')).toContain("WHERE bx.conversation_id = wc.id AND bx.category <> 'OTHERS' ORDER BY bm.created_at DESC, bm.id DESC LIMIT 1");
  });

  it('is the same fragment in the reports and in the list, and the opening message reads its answer', async () => {
    expect(facts).toContain(conversationCategoryJoins('wc'));
    expect(facts).toContain("ORDER BY (labelled.category <> 'OTHERS' AND mc.category = 'OTHERS') ASC");
    const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({ rows: [] }));
    const history = new ConversationHistoryService({ query } as never);
    await history.list({ search: 'budi', review_only: true, scope: { all: true } });
    await history.list({ search: 'budi', review_only: true, manual_only: true, scope: { all: true } });
    const calls = query.mock.calls as unknown as Array<[string, unknown[]]>;
    const [plainSql, plainValues] = calls[0]!;
    const [manualSql, manualValues] = calls[1]!;
    expect(plainSql).toContain(conversationCategoryJoins('c'));
    expect(plainSql).toContain("ORDER BY (labelled.category <> 'OTHERS' AND x.category = 'OTHERS') ASC");
    expect(plainSql).not.toContain('AND s.manually_labelled');
    expect(manualSql).toContain('AND s.manually_labelled');
    expect(manualValues).toEqual(plainValues);
  });

  it('keeps counting a relayed follow-up as held back after a person relabels it', () => {
    expect(facts).toContain("OR (lc.ai_label_source = 'conversation' AND mc.forward_status = 'SKIPPED')");
  });
});
