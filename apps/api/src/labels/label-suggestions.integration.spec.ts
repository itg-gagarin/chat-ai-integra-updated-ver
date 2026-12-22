import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RulePolicyService } from '../rules/rule-policy.service';
import { RulePolicyStoreService } from '../rules/rule-policy-store.service';
import type { RulePolicySnapshot } from '../rules/rule-policy.schema';
import { RuleSourceAdapterService } from '../rules/rule-source-adapter.service';
import { loadYamlSnapshot } from '../rules/testing/rule-policy.harness';
import { groupKey, suggestionId } from './label-suggestions.logic';
import { LabelSuggestionsService, SuggestionInputSchema } from './label-suggestions.service';

/**
 * Rule suggestions against a real Postgres with migrations 023-026 applied (docs/MANUAL-LABELING-PLAN.md
 * §3.6 D): the real policy store and the real draft service write a DRAFT, validated exactly as an
 * editor's save; the published policy is never touched. The model is mocked.
 *
 * Opt-in: TEST_DATABASE_URL=postgresql://integra:integra@postgres:5432/integra_ai npx vitest run src/labels
 * Every test runs in a transaction that is rolled back. Draft version numbers come from a counter
 * here rather than the database sequence, which a rollback would not give back.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

function databaseOn(client: PoolClient) {
  return {
    pool: null,
    query: (text: string, values: unknown[] = []) => client.query(text, values),
    async transaction<T>(work: (inner: PoolClient) => Promise<T>): Promise<T> {
      await client.query('SAVEPOINT suggestion_work');
      try {
        const result = await work(client);
        await client.query('RELEASE SAVEPOINT suggestion_work');
        return result;
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT suggestion_work');
        throw error;
      }
    },
  };
}

const ACTOR = { id: randomUUID(), email: 'suggestion-test@example.test', name: 'Suggestion Test' };
const SPAM = suggestionId(groupKey({ ai_category: 'SALES', ai_others_reason: null, human_category: 'OTHERS', human_others_reason: 'spam' }));
const VENDOR = suggestionId(groupKey({ ai_category: 'OTHERS', ai_others_reason: 'unclear', human_category: 'SUPPLIER', human_others_reason: null }));

describe.skipIf(!DATABASE_URL)('rule suggestions in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let snapshot: RulePolicySnapshot;
  let structuredChat: ReturnType<typeof vi.fn>;
  let service: LabelSuggestionsService;
  let nextVersion = 900_000;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    snapshot = (await loadYamlSnapshot()).snapshot;
  });
  afterAll(async () => { await pool?.end(); });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    // Only what each test seeds takes part: no approved correction, no open draft, no stored suggestion.
    await client.query(`UPDATE label_corrections SET status = 'rejected' WHERE status = 'approved'`);
    await client.query(`UPDATE rule_policy_versions SET status = 'ARCHIVED' WHERE status = 'DRAFT'`);
    await client.query(`DELETE FROM label_suggestions`);
    const database = databaseOn(client);
    const store = new RulePolicyStoreService(database as never);
    store.nextVersion = async () => { nextVersion += 1; return nextVersion; };
    const registry = {
      policySnapshot: () => snapshot, yamlPolicySnapshot: () => snapshot,
      getPolicy: (kind: string) => (kind === 'CATEGORY_POLICY' ? snapshot.categories : undefined),
      activePolicy: () => ({ source: 'YAML', version: null, document_hash: null, published_at: null, published_by_email: null, degraded_reason: null }),
    };
    const adapter = new RuleSourceAdapterService();
    const policies = new RulePolicyService(store, registry as never, adapter, {} as never);
    structuredChat = vi.fn(async () => ({ content: { why: 'A loan advert is spam, not a purchase enquiry.', test: 'Is the sender selling money?' }, model: 'claude-test' }));
    service = new LabelSuggestionsService(database as never, policies, store, registry as never, adapter, { structuredChat } as never);
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
    client.release();
  });

  let conversation: string | null = null;
  /** One approved correction (or `status`), on its own customer message. */
  async function correction(text: string, label: { ai: string; aiReason?: string | null; human: string; humanReason?: string | null }, status = 'approved') {
    if (!conversation) {
      const chatbot = (await client.query<{ id: string }>(`INSERT INTO chatbots(code, name) VALUES ($1, 'Suggestion test') RETURNING id`, [`suggestion-test-${randomUUID()}`])).rows[0]!.id;
      conversation = (await client.query<{ id: string }>(`INSERT INTO conversations(chatbot_id, channel) VALUES ($1, 'whatsapp') RETURNING id`, [chatbot])).rows[0]!.id;
    }
    const message = randomUUID();
    await client.query(
      `INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, processed_in_message_id)
       VALUES ($1, $2, 'whatsapp', 'INBOUND', 'USER', 'text', $3, $1)`, [message, conversation, JSON.stringify({ type: 'text', text })],
    );
    await client.query(
      `INSERT INTO label_corrections(inbound_message_id, conversation_id, message_text, language, ai_category, ai_others_reason, ai_confidence,
         ai_label_source, human_category, human_others_reason, status, created_by_email, note, created_at)
       VALUES ($1, $2, $3, 'id', $4, $5, 'low', 'classifier', $6, $7, $8, $9, 'loan advert', clock_timestamp())`,
      [message, conversation, text, label.ai, label.aiReason ?? null, label.human, label.humanReason ?? null, status, ACTOR.email],
    );
  }
  const spam = (text: string, status = 'approved') => correction(text, { ai: 'SALES', human: 'OTHERS', humanReason: 'spam' }, status);
  const vendor = (text: string) => correction(text, { ai: 'OTHERS', aiReason: 'unclear', human: 'SUPPLIER' });

  beforeEach(() => { conversation = null; });

  it('groups approved corrections only, leaves agreeing pairs out, and applies the threshold', async () => {
    for (const text of ['Pinjaman cepat cair', 'Dana tunai tanpa jaminan', 'Investasi emas untung besar']) await spam(text);
    await spam('Pending, not counted', 'pending');
    await vendor('Kami pabrik engsel');
    await vendor('Kami distributor rel laci');
    for (const text of ['Butuh 10 meja', 'Butuh 20 kursi', 'Butuh 30 lemari']) await correction(text, { ai: 'SALES', human: 'SALES' });
    const list = await service.list();
    expect(list.groups.map((group) => [group.id, group.count])).toEqual([[SPAM, 3]]);
    expect(structuredChat).not.toHaveBeenCalled();
  });

  it('drafts the wording only when asked, keeps it, and reads it back without asking again', async () => {
    for (const text of ['Pinjaman cepat cair', 'Dana tunai tanpa jaminan', 'Investasi emas untung besar']) await spam(text);
    await service.list();
    expect(structuredChat).not.toHaveBeenCalled();
    await service.draftWording(SPAM, ACTOR);
    const listed = await service.list();
    expect(structuredChat).toHaveBeenCalledOnce();
    expect(listed.groups[0]!.wording).toMatchObject({ why: 'A loan advert is spam, not a purchase enquiry.', source: 'model' });
  });

  it('adds to a new draft created from the live policy, validated like any draft, never touching the published one, and only once', async () => {
    for (const text of ['Pinjaman cepat cair', 'Dana tunai tanpa jaminan', 'Investasi emas untung besar']) await spam(text);
    const published = (await client.query(`SELECT version, document_hash FROM rule_policy_versions WHERE status = 'PUBLISHED'`)).rows;
    const input = SuggestionInputSchema.parse({
      examples: [{ text: 'Pinjaman cepat cair, tanpa jaminan', language: 'id' }, { text: 'Investasi emas untung besar tiap bulan', language: 'id' }],
      why: 'A loan or investment advert is spam, not a purchase enquiry.',
    });

    const preview = await service.preview(SPAM, input);
    expect(preview).toMatchObject({ target: { kind: 'new_draft' }, valid: true, discriminator: { pair: ['SALES', 'OTHERS'], mode: 'append' } });
    expect((await client.query(`SELECT count(*)::int AS drafts FROM rule_policy_versions WHERE status = 'DRAFT'`)).rows[0]).toEqual({ drafts: 0 });

    const added = await service.add(SPAM, input, ACTOR);
    expect(added).toMatchObject({ created_draft: true });
    const draft = (await client.query(`SELECT status, categories FROM rule_policy_versions WHERE version = $1`, [added.draft_version])).rows[0];
    expect(draft.status).toBe('DRAFT');
    const others = draft.categories.categories.definitions.OTHERS.examples.map((example: { text: string }) => example.text);
    expect(others).toEqual(expect.arrayContaining(['Pinjaman cepat cair, tanpa jaminan', 'Investasi emas untung besar tiap bulan']));
    const pair = draft.categories.categories.discriminators.find((entry: { pair: string[] }) => entry.pair.includes('SALES') && entry.pair.includes('OTHERS'));
    expect(pair.examples.slice(-2).map((example: { category: string }) => example.category)).toEqual(['OTHERS', 'OTHERS']);
    expect((await client.query(`SELECT version, document_hash FROM rule_policy_versions WHERE status = 'PUBLISHED'`)).rows).toEqual(published);
    expect((await client.query(`SELECT status, draft_version, acted_by_email, corrections_at_action FROM label_suggestions WHERE id = $1`, [SPAM])).rows[0])
      .toEqual({ status: 'added', draft_version: added.draft_version, acted_by_email: ACTOR.email, corrections_at_action: 3 });
    // Audited like an editor's draft; no PUBLISH.
    expect((await client.query(`SELECT action FROM rule_policy_audit_log WHERE policy_version = $1`, [added.draft_version])).rows.map((row) => row.action).sort())
      .toEqual(['CREATE_DRAFT', 'SAVE_DRAFT']);

    // The same texts again: already in the draft, so nothing to add.
    await expect(service.add(SPAM, input, ACTOR)).rejects.toThrow(/Nothing to add/);
    // A new text goes into the same open draft.
    const more = await service.add(SPAM, SuggestionInputSchema.parse({ examples: [{ text: 'Promo arisan online', language: 'id' }], why: 'Also spam.' }), ACTOR);
    expect(more).toMatchObject({ draft_version: added.draft_version, created_draft: false });
  });

  it('hides a dismissed group until a new correction joins it', async () => {
    for (const text of ['Kami pabrik engsel', 'Kami distributor rel laci', 'Kami jual cat kayu']) await vendor(text);
    expect((await service.list()).groups.map((group) => group.id)).toEqual([VENDOR]);
    await service.dismiss(VENDOR, ACTOR);
    expect((await service.list()).groups).toEqual([]);
    await vendor('Kami supplier lem');
    expect((await service.list()).groups[0]).toMatchObject({ id: VENDOR, status: 'dismissed', new_since_action: 1, hidden: false });
  });
});
