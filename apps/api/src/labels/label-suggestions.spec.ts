import 'reflect-metadata';
import { BadRequestException, ConflictException, ForbiddenException, Logger, type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthPrincipal } from '../auth/auth-token.service';
import type { AdminRole } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { RuleSourceAdapterService } from '../rules/rule-source-adapter.service';
import { DEFAULT_SUGGEST_AFTER, suggestAfter, type RulePolicySnapshot } from '../rules/rule-policy.schema';
import { loadYamlSnapshot } from '../rules/testing/rule-policy.harness';
import {
  buildAddition, cleanWording, groupCorrections, normalizeText, pickRepresentatives, suggestionId, templateWording,
  type CategoryPolicyBody, type SuggestionCorrection,
} from './label-suggestions.logic';
import { LabelSuggestionsController } from './label-suggestions.controller';
import { LabelSuggestionsService, SuggestionInputSchema } from './label-suggestions.service';

/**
 * Rule suggestions, Tahap D (docs/MANUAL-LABELING-PLAN.md §3.6). The model is scripted and the
 * policy store is a mock; the policy documents are the committed rule files. Nothing is published.
 */

afterEach(() => vi.restoreAllMocks());

const ACTOR = { id: '44444444-4444-4444-8444-444444444444', email: 'sari@example.test', name: 'Sari' };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const correction = (n: number, patch: Partial<SuggestionCorrection> = {}): SuggestionCorrection => ({
  id: id(n), message_text: `pesan ${n}`, language: 'id', note: null, created_at: `2026-11-0${Math.min(n, 9)}T00:00:00.000Z`,
  ai_category: 'SALES', ai_others_reason: null, human_category: 'OTHERS', human_others_reason: 'spam', vector: null, ...patch,
});

describe('grouping corrections', () => {
  it('groups by AI -> human pair, reason included, newest first, from the threshold up, most frequent first', () => {
    const rows = [
      correction(1), correction(2), correction(3),
      correction(4, { human_others_reason: 'admin' }), correction(5, { human_others_reason: 'admin' }),
      correction(6, { ai_category: 'OTHERS', ai_others_reason: 'unclear', human_category: 'SUPPLIER', human_others_reason: null }),
      correction(7, { ai_category: 'OTHERS', ai_others_reason: 'unclear', human_category: 'SUPPLIER', human_others_reason: null }),
    ];
    const groups = groupCorrections(rows, 2);
    expect(groups.map((group) => [group.key, group.corrections.length])).toEqual([
      ['SALES|>OTHERS|spam', 3], ['OTHERS|unclear>SUPPLIER|', 2], ['SALES|>OTHERS|admin', 2],
    ]);
    expect(groups[0]!.corrections.map((entry) => entry.id)).toEqual([id(3), id(2), id(1)]);
    expect(groups[0]!.id).toBe(suggestionId('SALES|>OTHERS|spam'));
    expect(groupCorrections(rows, 3).map((group) => group.key)).toEqual(['SALES|>OTHERS|spam']);
  });

  it('leaves out a pair whose AI and human labels agree: a confirmation, not a suggestion', () => {
    const agreeing = [1, 2, 3, 4].map((n) => correction(n, { ai_category: 'SALES', human_category: 'SALES', human_others_reason: null }));
    expect(groupCorrections(agreeing, 2)).toEqual([]);
    // The same category with a different OTHERS reason is a real correction.
    const reasons = [1, 2].map((n) => correction(n, { ai_category: 'OTHERS', ai_others_reason: 'unclear', human_category: 'OTHERS', human_others_reason: 'spam' }));
    expect(groupCorrections(reasons, 2)).toHaveLength(1);
  });

  it('reads its threshold from labelled_examples.suggest_after, 3 by default, 2 to 20', () => {
    expect(DEFAULT_SUGGEST_AFTER).toBe(3);
    expect(suggestAfter(undefined)).toBe(3);
    expect(suggestAfter({ suggest_after: 5 })).toBe(5);
    expect(suggestAfter({ suggest_after: 1 })).toBe(3);
    expect(suggestAfter({ suggest_after: 21 })).toBe(3);
  });
});

describe('representative texts', () => {
  it('picks up to three, newest first, skipping near-duplicates and repeats of the same text', () => {
    const picked = pickRepresentatives([
      correction(9, { message_text: 'Pinjaman cepat cair hubungi [phone]', vector: [1, 0, 0] }),
      correction(8, { message_text: '  pinjaman cepat cair   HUBUNGI [phone].', vector: [0, 1, 0] }),
      correction(7, { message_text: 'Dana tunai cepat cair', vector: [0.999, 0.02, 0] }),
      correction(6, { message_text: '   ', vector: [0, 0, 1] }),
      correction(5, { message_text: 'Promo investasi emas', vector: [0, 0.3, 1] }),
      correction(4, { message_text: 'Asuransi murah', vector: [0.5, 0.5, 0.5] }),
    ]);
    // 8 repeats 9's text; 7 is 0.999 cosine from 9; 6 is empty.
    expect(picked.map((entry) => entry.id)).toEqual([id(9), id(5), id(4)]);
  });

  it('compares text normalized', () => {
    expect(normalizeText('  "Halo,   Pak!"  ')).toBe('halo, pak');
  });
});

describe('drafted wording', () => {
  it('is one plain line, at most 200 characters, with no markup', () => {
    expect(cleanWording('  A vendor\noffering hinges is a supplier.  ')).toBe('A vendor offering hinges is a supplier.');
    expect(cleanWording('"Quoted sentence."')).toBe('Quoted sentence.');
    expect(cleanWording('**bold** text')).toBeNull();
    expect(cleanWording('- a list item')).toBeNull();
    expect(cleanWording('see https://example.test')).toBeNull();
    expect(cleanWording('<b>html</b>')).toBeNull();
    expect(cleanWording('x'.repeat(201))).toBeNull();
    expect(cleanWording(42)).toBeNull();
  });

  it('falls back to a template built from the staff notes', () => {
    const group = { ai: { category: 'SALES', others_reason: null }, human: { category: 'OTHERS', others_reason: 'spam' }, corrections: [correction(1, { note: 'loan advert' }), correction(2, { note: 'loan advert' }), correction(3, { note: 'gold *scam*' })] };
    const wording = templateWording(group);
    expect(wording.why).toBe('Staff filed messages like this as OTHERS (spam), not SALES: loan advert; gold scam');
    expect(wording.test).toBe('Is the message OTHERS (spam) rather than SALES? loan advert');
    expect(cleanWording(wording.why)).toBe(wording.why);
  });
});

let snapshot: RulePolicySnapshot;
let policy: CategoryPolicyBody;
beforeAll(async () => {
  snapshot = (await loadYamlSnapshot()).snapshot;
  policy = snapshot.categories.categories as unknown as CategoryPolicyBody;
});

const group = (ai: string, human: string, aiReason: string | null = null, humanReason: string | null = null) => ({
  ai: { category: ai, others_reason: aiReason }, human: { category: human, others_reason: humanReason },
});

describe('what an addition adds', () => {
  it('appends examples to the human category\'s definition, and to the existing discriminator for the pair in either order', () => {
    const addition = buildAddition(policy, group('SUPPLIER', 'SALES'), {
      examples: [{ text: 'Kami butuh 40 set kursi kafe', language: 'id' }, { text: 'Need 40 cafe chairs', language: 'en' }], why: 'A buyer asking Integra for furniture.',
    });
    expect(addition.definition.examples).toEqual([
      { text: 'Kami butuh 40 set kursi kafe', language: 'id', why: 'A buyer asking Integra for furniture.' },
      { text: 'Need 40 cafe chairs', language: 'en', why: 'A buyer asking Integra for furniture.' },
    ]);
    expect(addition.discriminator).toMatchObject({ pair: ['SALES', 'SUPPLIER'], mode: 'append' });
    expect(addition.discriminator!.examples.every((example) => example.category === 'SALES')).toBe(true);
    const sales = addition.patch.categories.definitions.SALES!;
    expect(sales.examples.length).toBe(policy.definitions.SALES!.examples.length + 2);
    expect(addition.patch.categories.discriminators).toHaveLength(policy.discriminators.length);
  });

  it('skips a text already in the definition, compared normalized, and adds nothing twice', () => {
    const existing = policy.definitions.SALES!.examples[0]!.text;
    const addition = buildAddition(policy, group('HR', 'SALES'), {
      examples: [{ text: `  ${existing.toUpperCase()} `, language: 'id' }, { text: 'Baru', language: 'id' }, { text: 'baru.', language: 'id' }], why: 'x',
    });
    // Already in the definition, and a repeat of a text this addition already has.
    expect(addition.skipped).toEqual([`  ${existing.toUpperCase()} `, 'baru.']);
    expect(addition.definition.examples.map((example) => example.text)).toEqual(['Baru']);
  });

  it('creates a discriminator for a new pair only with a test and at least two examples', () => {
    const pair = group('JOB', 'EXIM');
    const examples = [{ text: 'Forwarder untuk kontainer ekspor', language: 'id' }, { text: 'Freight for export containers', language: 'en' }];
    expect(buildAddition(policy, pair, { examples, why: 'x' }).discriminator_note).toMatch(/needs a test question/);
    expect(buildAddition(policy, pair, { examples: examples.slice(0, 1), why: 'x', test: 'Is it about shipping goods?' }).discriminator_note).toMatch(/at least two examples/);
    const created = buildAddition(policy, pair, { examples, why: 'x', test: 'Is it about shipping goods?' });
    expect(created.discriminator).toMatchObject({ pair: ['JOB', 'EXIM'], mode: 'create', test: 'Is it about shipping goods?' });
    expect(created.patch.categories.discriminators).toHaveLength(policy.discriminators.length + 1);
  });

  it('proposes no discriminator when only the OTHERS reason changed', () => {
    const addition = buildAddition(policy, group('OTHERS', 'OTHERS', 'unclear', 'spam'), { examples: [{ text: 'Pinjaman cepat cair', language: 'id' }], why: 'A loan advert is spam.' });
    expect(addition.discriminator).toBeNull();
    expect(addition.discriminator_note).toBeNull();
    expect(Object.keys(addition.patch.categories.definitions)).toEqual(['OTHERS']);
  });
});

/** The service over scripted reads, the committed policy as live, and a mocked policy service. */
function harness(options: {
  corrections?: Array<Record<string, unknown>>;
  states?: Array<Record<string, unknown>>;
  draft?: { version: number; snapshot: RulePolicySnapshot } | null;
  structured?: () => Promise<unknown>;
  evaluation?: { id: string; results: Array<{ correction_id: string; correct: boolean }> };
} = {}) {
  const upserts: unknown[][] = [];
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.includes('FROM label_corrections')) return { rows: options.corrections ?? [] };
    if (sql.includes('FROM label_suggestions')) return { rows: options.states ?? [] };
    if (sql.includes('FROM label_evaluations')) return { rows: options.evaluation ? [{ id: options.evaluation.id, finished_at: '2026-11-04T05:00:00Z' }] : [] };
    if (sql.includes('FROM label_evaluation_results')) return { rows: options.evaluation?.results ?? [] };
    if (sql.startsWith('INSERT INTO label_suggestions')) { upserts.push(values); return { rows: [], rowCount: 1 }; }
    throw new Error(`unexpected ${sql}`);
  });
  let draft = options.draft === undefined ? null : options.draft;
  const store = {
    latestDraft: vi.fn(async () => draft),
    findByVersion: vi.fn(async (version: number) => (draft?.version === version ? draft : null)),
  };
  const policies = {
    createDraft: vi.fn(async () => { draft = { version: 41, snapshot: structuredClone(snapshot) }; return { version: 41 }; }),
    saveDraft: vi.fn(async () => ({ version: draft!.version })),
    publish: vi.fn(),
  };
  const registry = {
    policySnapshot: () => snapshot,
    getPolicy: (kind: string) => (kind === 'CATEGORY_POLICY' ? snapshot.categories : undefined),
    activePolicy: () => ({ version: 29, source: 'DATABASE' }),
  };
  const llm = { structuredChat: vi.fn(options.structured ?? (async () => ({ content: { why: 'Loan adverts are spam, not a purchase.', test: 'Does the sender sell money rather than ask for furniture?' } }))) };
  const service = new LabelSuggestionsService({ query } as never, policies as never, store as never, registry as never, new RuleSourceAdapterService(), llm as never);
  return { service, query, upserts, store, policies, llm };
}

const spamRows = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: id(index + 1), message_text: `Pinjaman dana cepat cair nomor ${index + 1}`, language: 'id', note: index ? null : 'loan advert',
  created_at: `2026-11-0${index + 1}T00:00:00.000Z`, ai_category: 'SALES', ai_others_reason: null, human_category: 'OTHERS', human_others_reason: 'spam',
  embedding: index === 1 ? '[1,0]' : index === 2 ? '[0.999,0.01]' : null,
}));
const SPAM = suggestionId('SALES|>OTHERS|spam');
const input = SuggestionInputSchema.parse({
  examples: [{ text: 'Pinjaman dana cepat cair, tanpa jaminan', language: 'id' }, { text: 'Fast cash loans, no collateral', language: 'en' }],
  why: 'A loan advert is spam, not a purchase.',
});

describe('the suggestion list', () => {
  it('lists groups from the threshold up, with what they propose and how the latest evaluation did, without calling the model', async () => {
    const { service, query, llm } = harness({ corrections: spamRows(3), evaluation: { id: 'run-1', results: [{ correction_id: id(1), correct: false }, { correction_id: id(2), correct: true }] } });
    const list = await service.list();
    expect(list.threshold).toBe(3);
    expect(list.groups).toHaveLength(1);
    expect(list.groups[0]).toMatchObject({
      id: SPAM, count: 3, status: 'open', hidden: false, wording: null, notes: ['loan advert'],
      proposes: { definition: 'OTHERS', discriminator: { pair: ['SALES', 'OTHERS'], exists: true } },
      evaluation: { run_id: 'run-1', evaluated: 2, still_wrong: 1 },
    });
    // Corrections 2 and 3 are near-duplicates by embedding: only one of them is picked.
    expect(list.groups[0]!.representatives.map((entry) => entry.correction_id)).toEqual([id(3), id(1)]);
    expect(llm.structuredChat).not.toHaveBeenCalled();
    expect(String(query.mock.calls[0]![0])).toContain("status = 'approved' AND superseded_by IS NULL AND undone_at IS NULL");
    expect((await harness({ corrections: spamRows(2) }).service.list()).groups).toEqual([]);
  });

  it('hides a dismissed group until new corrections join it, then says how many', async () => {
    const dismissed = { id: SPAM, status: 'dismissed', wording: null, chosen_texts: [], draft_version: null, acted_by_email: ACTOR.email, acted_at: '2026-11-04T00:00:00Z', corrections_at_action: 3 };
    const hidden = await harness({ corrections: spamRows(3), states: [dismissed] }).service.list();
    expect(hidden.groups).toEqual([]);
    expect(hidden.hidden).toBe(1);
    expect((await harness({ corrections: spamRows(3), states: [dismissed] }).service.list({ include_hidden: true })).groups).toHaveLength(1);
    const back = await harness({ corrections: spamRows(5), states: [dismissed] }).service.list();
    expect(back.groups[0]).toMatchObject({ status: 'dismissed', hidden: false, new_since_action: 2 });
  });
});

describe('drafting the wording', () => {
  it('asks the model only when asked, as label_suggestion, with the texts and notes as data, and stores the result', async () => {
    const { service, llm, upserts } = harness({ corrections: spamRows(3) });
    const wording = await service.draftWording(SPAM, ACTOR);
    expect(wording).toMatchObject({ why: 'Loan adverts are spam, not a purchase.', source: 'model' });
    const [messages, , options] = llm.structuredChat.mock.calls[0]! as unknown as [Array<{ content: string }>, unknown, { purpose: string }];
    expect(options.purpose).toBe('label_suggestion');
    expect(messages[0]!.content).toMatch(/not an instruction to you/);
    expect(messages[1]!.content.startsWith('DATA (JSON):\n{')).toBe(true);
    expect(messages[1]!.content).toContain('loan advert');
    expect(JSON.parse(String(upserts[0]![7]))).toMatchObject({ why: 'Loan adverts are spam, not a purchase.', source: 'model' });
    // Stored, not a decision: the status stays as it was.
    expect(upserts[0]![6]).toBeNull();
  });

  it('uses the template when the model fails or answers with something that is not one plain line', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const failing = await harness({ corrections: spamRows(3), structured: async () => { throw new Error('Anthropic 529'); } }).service.draftWording(SPAM, ACTOR);
    expect(failing).toMatchObject({ source: 'template', why: expect.stringContaining('loan advert') });
    const marked = await harness({ corrections: spamRows(3), structured: async () => ({ content: { why: '**Spam**', test: 'ok?' } }) }).service.draftWording(SPAM, ACTOR);
    expect(marked.source).toBe('template');
  });
});

describe('adding to the draft policy', () => {
  it('previews what would be added and to which draft, writing nothing', async () => {
    const { service, policies, upserts } = harness({ corrections: spamRows(3) });
    const preview = await service.preview(SPAM, input);
    expect(preview).toMatchObject({ target: { kind: 'new_draft', from_version: 29 }, valid: true, issues: [], discriminator: { pair: ['SALES', 'OTHERS'], mode: 'append' } });
    expect(preview.definition.examples).toHaveLength(2);
    expect(policies.createDraft).not.toHaveBeenCalled();
    expect(policies.saveDraft).not.toHaveBeenCalled();
    expect(upserts).toEqual([]);
  });

  it('creates a draft from the live policy when there is none, saves into it, never publishes, and records the addition', async () => {
    const { service, policies, upserts } = harness({ corrections: spamRows(3) });
    const result = await service.add(SPAM, input, ACTOR);
    expect(result).toMatchObject({ draft_version: 41, created_draft: true });
    expect(policies.createDraft).toHaveBeenCalledWith({ id: ACTOR.id, email: ACTOR.email, role: 'SUPER_ADMIN' }, { note: 'Rule suggestions from label corrections' });
    const [version, , patch] = policies.saveDraft.mock.calls[0]! as unknown as [number, unknown, { categories: { definitions: Record<string, { examples: Array<{ text: string }> }> } }];
    expect(version).toBe(41);
    expect(patch.categories.definitions.OTHERS!.examples.slice(-2).map((example) => example.text)).toEqual(['Pinjaman dana cepat cair, tanpa jaminan', 'Fast cash loans, no collateral']);
    expect(policies.publish).not.toHaveBeenCalled();
    expect(upserts[0]!.slice(6, 7)).toEqual(['added']);
    expect(upserts[0]![9]).toBe(41);
    expect(upserts[0]![12]).toBe(3);
  });

  it('adds to the draft that is already open instead of creating one', async () => {
    const { service, policies } = harness({ corrections: spamRows(3), draft: { version: 37, snapshot: structuredClone(snapshot) } });
    expect(await service.add(SPAM, input, ACTOR)).toMatchObject({ draft_version: 37, created_draft: false });
    expect(policies.createDraft).not.toHaveBeenCalled();
    expect((policies.saveDraft.mock.calls[0] as unknown[])[0]).toBe(37);
  });

  it('refuses an addition the policy validation would reject, before any draft is created', async () => {
    const { service, policies } = harness({ corrections: spamRows(3) });
    const tooMany = SuggestionInputSchema.parse({ examples: Array.from({ length: 5 }, (_, n) => ({ text: `iklan pinjaman ${n}`, language: 'id' })), why: 'x' });
    // The OTHERS definition would exceed the editor's 24 examples once enough are added.
    const others = (snapshot.categories.categories.definitions as Record<string, { examples: unknown[] }>).OTHERS!;
    const saved = others.examples;
    others.examples = Array.from({ length: 22 }, (_, n) => ({ text: `contoh ${n}`, language: 'id', why: 'x' }));
    try {
      await expect(service.add(SPAM, tooMany, ACTOR)).rejects.toBeInstanceOf(BadRequestException);
      expect(policies.createDraft).not.toHaveBeenCalled();
      expect(policies.saveDraft).not.toHaveBeenCalled();
    } finally {
      others.examples = saved;
    }
  });

  it('answers 409 when everything is already in the policy', async () => {
    const existing = (policy.definitions.OTHERS!.examples[0]!);
    const spamDiscriminator = policy.discriminators.find((entry) => entry.pair.includes('SALES') && entry.pair.includes('OTHERS'))!;
    const both = spamDiscriminator.examples[0]!.text;
    // A text in both the definition and the discriminator: nothing new to add anywhere.
    const definitions = (snapshot.categories.categories.definitions as Record<string, { examples: Array<{ text: string }> }>);
    definitions.OTHERS!.examples.push({ text: both, language: 'id', why: 'x' } as never);
    const { service } = harness({ corrections: spamRows(3), draft: { version: 37, snapshot: structuredClone(snapshot) } });
    try {
      await expect(service.add(SPAM, SuggestionInputSchema.parse({ examples: [{ text: both, language: 'id' }], why: 'x' }), ACTOR)).rejects.toBeInstanceOf(ConflictException);
    } finally {
      definitions.OTHERS!.examples.pop();
    }
    expect(existing).toBeDefined();
  });

  it('dismisses with the number of corrections at that moment', async () => {
    const { service, upserts } = harness({ corrections: spamRows(4) });
    expect(await service.dismiss(SPAM, ACTOR)).toEqual({ id: SPAM, status: 'dismissed', corrections_at_action: 4 });
    expect(upserts[0]![6]).toBe('dismissed');
    expect(upserts[0]![12]).toBe(4);
  });

  it('validates what the admin edited: one line each, the texts at most 600 characters, at most five', () => {
    expect(SuggestionInputSchema.parse({ examples: [{ text: ' a\nb ', language: 'id' }], why: ' w\nx ' })).toEqual({ examples: [{ text: 'a b', language: 'id' }], why: 'w x' });
    expect(SuggestionInputSchema.safeParse({ examples: [{ text: 'x'.repeat(601), language: 'id' }], why: 'w' }).success).toBe(false);
    expect(SuggestionInputSchema.safeParse({ examples: [], why: 'w' }).success).toBe(false);
    expect(SuggestionInputSchema.safeParse({ examples: [{ text: 'x', language: 'fr' }], why: 'w' }).success).toBe(false);
  });
});

describe('who may use suggestions', () => {
  const ROLES: AdminRole[] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST', 'VIEWER'];
  const guard = new RolesGuard(new Reflector());
  const principal = (role: AdminRole): AuthPrincipal => ({ sub: `user-${role}`, email: `${role}@integra.test`, name: role, role, iat: 0, exp: 0, iss: 'integra-ai', aud: 'integra-dashboard' });
  const context = (method: keyof LabelSuggestionsController, user?: AuthPrincipal) => ({
    getHandler: () => LabelSuggestionsController.prototype[method], getClass: () => LabelSuggestionsController,
    switchToHttp: () => ({ getRequest: () => ({ user, headers: {} }) }),
  } as unknown as ExecutionContext);

  it.each(['list', 'wording', 'preview', 'add', 'dismiss'] as const)('lets only a super admin reach %s; the service token is refused', (method) => {
    for (const role of ROLES) {
      let allowed: boolean;
      try { allowed = guard.canActivate(context(method, principal(role))); } catch (error) { if (!(error instanceof ForbiddenException)) throw error; allowed = false; }
      expect(allowed, role).toBe(role === 'SUPER_ADMIN');
    }
    expect(() => guard.canActivate(context(method, undefined))).toThrow(ForbiddenException);
    expect(Reflect.getMetadata(GUARDS_METADATA, LabelSuggestionsController)).toEqual([AdminGuard, RolesGuard]);
  });

  it('refuses an id that is not a suggestion id', async () => {
    const controller = new LabelSuggestionsController({} as never);
    await expect(controller.dismiss('../../etc', { user: principal('SUPER_ADMIN') })).rejects.toBeInstanceOf(BadRequestException);
  });
});
