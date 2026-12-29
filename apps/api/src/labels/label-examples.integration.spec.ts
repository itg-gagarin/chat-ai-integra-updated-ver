import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LabelCorrectionsService, LabelCorrectionSchema } from './label-corrections.service';
import { LabelExamplesService } from './label-examples.service';
import { LabelReviewService } from './label-review.service';

/**
 * Labelled examples against a real Postgres with pgvector and migrations 023-024 applied
 * (docs/MANUAL-LABELING-PLAN.md §3.6 B). The embedding is fake and deterministic: a text maps to a
 * three-dimensional vector by its keywords, so cosine similarities are known in advance. Nothing
 * calls OpenRouter.
 *
 * Opt-in: TEST_DATABASE_URL=postgresql://integra:integra@postgres:5432/integra_ai npx vitest run src/labels
 * Every test runs in a transaction that is rolled back.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

function databaseOn(client: PoolClient) {
  return {
    query: (text: string, values: unknown[] = []) => client.query(text, values),
    async transaction<T>(work: (inner: PoolClient) => Promise<T>): Promise<T> {
      await client.query('SAVEPOINT label_work');
      try {
        const result = await work(client);
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        await client.query('SET CONSTRAINTS ALL DEFERRED');
        await client.query('RELEASE SAVEPOINT label_work');
        return result;
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT label_work');
        throw error;
      }
    },
  };
}

/** engsel (hinges) -> x, pintu (doors) -> y, magang (internship) -> z; "mirip" tilts towards y. */
function fakeVector(text: string): number[] {
  const lower = text.toLowerCase();
  if (lower.includes('mirip')) return [0.8, 0.6, 0];
  if (lower.includes('engsel')) return [1, 0, 0];
  if (lower.includes('pintu')) return [0, 1, 0];
  if (lower.includes('magang')) return [0, 0, 1];
  return [0.577, 0.577, 0.577];
}

const ACTOR = { id: randomUUID(), email: 'review-test@example.test', name: 'Review Test', role: 'SUPER_ADMIN' };
const CONFIG = { enabled: true, max_examples: 5, min_similarity: 0.6 };

describe.skipIf(!DATABASE_URL)('labelled examples in Postgres with pgvector', () => {
  let pool: Pool;
  let client: PoolClient;
  let model: string;
  let embedRecorded: ReturnType<typeof vi.fn>;
  let examples: LabelExamplesService;
  let review: LabelReviewService;
  let labels: LabelCorrectionsService;

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    // Earlier rows in this database must not take part: only what the test seeds is approved.
    await client.query(`UPDATE label_corrections SET status = 'rejected' WHERE status = 'approved'`);
    model = 'fake-embedding-model';
    embedRecorded = vi.fn(async (texts: string[]) => ({ vectors: texts.map(fakeVector), model }));
    const llm = { embeddingModel: () => model, embedRecorded };
    const database = databaseOn(client);
    examples = new LabelExamplesService(database as never, llm as never);
    review = new LabelReviewService(database as never, examples, llm as never);
    labels = new LabelCorrectionsService(database as never, { allGroups: () => [] } as never, examples);
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
    client.release();
  });

  /** A conversation with one classified customer message per text; returns the message ids. */
  async function seed(texts: string[]) {
    const chatbot = (await client.query<{ id: string }>(`INSERT INTO chatbots(code, name) VALUES ($1, 'Example test') RETURNING id`, [`example-test-${randomUUID()}`])).rows[0]!.id;
    const conversation = (await client.query<{ id: string }>(
      `INSERT INTO conversations(chatbot_id, channel, status) VALUES ($1, 'whatsapp', 'AI_ACTIVE') RETURNING id`, [chatbot],
    )).rows[0]!.id;
    const ids: string[] = [];
    for (const [index, text] of texts.entries()) {
      const id = randomUUID();
      await client.query(
        `INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, created_at, processed_in_message_id)
         VALUES ($1, $2, 'whatsapp', 'INBOUND', 'USER', 'text', $3, now() - interval '1 hour' + make_interval(secs => $4), $1)`,
        [id, conversation, JSON.stringify({ type: 'text', text }), index],
      );
      await client.query(
        `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, needs_manual_review, others_reason)
         VALUES ($1, $2, 'OTHERS', 'low', 'id', true, 'unclear')`,
        [conversation, id],
      );
      ids.push(id);
    }
    return { conversation, ids };
  }

  /** Labels each message SUPPLIER and returns the correction ids, in order. */
  async function corrections(texts: string[]) {
    const seeded = await seed(texts);
    const ids: string[] = [];
    for (const message of seeded.ids) {
      await labels.label(seeded.conversation, message, LabelCorrectionSchema.parse({ category: 'SUPPLIER', note: 'vendor' }), ACTOR);
      ids.push((await client.query<{ id: string }>(
        `SELECT id FROM label_corrections WHERE inbound_message_id = $1 AND superseded_by IS NULL AND undone_at IS NULL`, [message],
      )).rows[0]!.id);
    }
    return { ...seeded, corrections: ids };
  }

  const found = async (text: string, config = CONFIG, excludeIds?: string[]) =>
    (await examples.lookup(text, config, { excludeIds })).map((entry) => [entry.id, Math.round(entry.similarity * 100) / 100]);

  it('approving stores the embedding of the masked text and the model that made it', async () => {
    const { corrections: [id] } = await corrections(['kami pabrik engsel, telp 0812 0000 0001']);
    const approved = await review.review(id!, 'approve', ACTOR);
    expect(approved).toMatchObject({ status: 'approved', usable: true, embedding_model: model, reviewed_by: { email: ACTOR.email } });
    const row = (await client.query(`SELECT embedding::text AS embedding, embedding_model, reviewed_by_email, reviewed_at IS NOT NULL AS reviewed FROM label_corrections WHERE id = $1`, [id])).rows[0];
    expect(row).toEqual({ embedding: '[1,0,0]', embedding_model: model, reviewed_by_email: ACTOR.email, reviewed: true });
    expect(embedRecorded).toHaveBeenCalledWith(['kami pabrik engsel, telp [phone]'], { purpose: 'label_example_index' });
  });

  it('makes no embedding for a lookup while nothing is approved', async () => {
    await corrections(['kami pabrik engsel']);
    expect(await found('engsel lagi')).toEqual([]);
    expect(embedRecorded).not.toHaveBeenCalled();
  });

  it('returns approved corrections above the threshold, closest first, at most k, and honours excludeIds', async () => {
    const { corrections: [hinge, near, door] } = await corrections(['pabrik engsel', 'engsel mirip', 'jual pintu']);
    for (const id of [hinge, near, door]) await review.review(id!, 'approve', ACTOR);

    // cos([1,0,0], [1,0,0]) = 1, with [0.8,0.6,0] = 0.8, with [0,1,0] = 0.
    expect(await found('engsel')).toEqual([[hinge, 1], [near, 0.8]]);
    expect(await found('engsel', { ...CONFIG, max_examples: 1 })).toEqual([[hinge, 1]]);
    expect(await found('engsel', { ...CONFIG, min_similarity: 0.9 })).toEqual([[hinge, 1]]);
    expect(await found('engsel', CONFIG, [hinge!])).toEqual([[near, 0.8]]);
    // cos([0,1,0], [0.8,0.6,0]) is 0.6 up to rounding, so the threshold is set just under it.
    expect(await found('pintu', { ...CONFIG, min_similarity: 0.59 })).toEqual([[door, 1], [near, 0.6]]);
  });

  it('never returns a pending, rejected or disabled correction', async () => {
    const { corrections: [pending, rejected, disabled] } = await corrections(['engsel satu', 'engsel dua', 'engsel tiga']);
    await review.review(rejected!, 'reject', ACTOR);
    await review.review(disabled!, 'approve', ACTOR);
    await review.review(disabled!, 'disable', ACTOR);
    expect(pending).toBeDefined();
    expect(await found('engsel')).toEqual([]);
    // Re-enabled on its stored embedding: no second embedding call for it.
    const calls = embedRecorded.mock.calls.length;
    await review.review(disabled!, 'enable', ACTOR);
    expect(embedRecorded.mock.calls.length).toBe(calls);
    expect(await found('engsel')).toEqual([[disabled, 1]]);
  });

  it('never approves or returns a superseded or undone correction', async () => {
    const seeded = await corrections(['engsel lama', 'engsel undo']);
    const [replaced, undone] = seeded.corrections;
    // Approved, then the message is labelled again: the approved one is superseded.
    await review.review(replaced!, 'approve', ACTOR);
    await labels.label(seeded.conversation, seeded.ids[0]!, LabelCorrectionSchema.parse({ category: 'HR' }), ACTOR);
    // Approved, then undone.
    await review.review(undone!, 'approve', ACTOR);
    await labels.undo(seeded.conversation, seeded.ids[1]!, ACTOR);
    expect(await found('engsel')).toEqual([]);

    // And a pending correction that was superseded cannot be approved at all.
    const again = await corrections(['engsel baru']);
    await labels.label(again.conversation, again.ids[0]!, LabelCorrectionSchema.parse({ category: 'JOB' }), ACTOR);
    await expect(review.review(again.corrections[0]!, 'approve', ACTOR)).rejects.toThrow(/replaced by a newer one or undone/);
  });

  it('compares only embeddings from the same model', async () => {
    const { corrections: [id] } = await corrections(['pabrik engsel']);
    await review.review(id!, 'approve', ACTOR);
    expect(await found('engsel')).toEqual([[id, 1]]);
    model = 'another-embedding-model';
    examples.invalidate();
    const calls = embedRecorded.mock.calls.length;
    expect(await found('engsel')).toEqual([]);
    // Nothing usable under the new model: no embedding was even made.
    expect(embedRecorded.mock.calls.length).toBe(calls);
    // Re-enabling embeds it again under the model now in use.
    await review.review(id!, 'disable', ACTOR);
    await review.review(id!, 'enable', ACTOR);
    expect(await found('engsel')).toEqual([[id, 1]]);
  });

  it('lists the queue by status with counts, hiding superseded and undone ones unless asked', async () => {
    const seeded = await corrections(['engsel a', 'engsel b']);
    await labels.label(seeded.conversation, seeded.ids[0]!, LabelCorrectionSchema.parse({ category: 'HR' }), ACTOR);
    const pending = await review.list({ status: 'pending' });
    const ours = <T extends { conversation_id: string | null }>(rows: T[]) => rows.filter((row) => row.conversation_id === seeded.conversation);
    expect(ours(pending.data)).toHaveLength(2);
    expect(ours(pending.data).every((row) => row.active)).toBe(true);
    const all = await review.list({ status: 'pending', include_inactive: true });
    expect(ours(all.data)).toHaveLength(3);
    expect(ours(all.data).find((row) => !row.active)).toMatchObject({ inactive_reason: 'superseded', ai: { category: 'OTHERS', others_reason: 'unclear' }, human: { category: 'SUPPLIER' } });
    const pendingCounts = all.meta.counts.pending!;
    expect(pendingCounts.total - pendingCounts.active).toBeGreaterThanOrEqual(1);
    const one = await review.list({ id: seeded.corrections[1] });
    expect(one.data.map((row) => row.id)).toEqual([seeded.corrections[1]]);
  });
});
