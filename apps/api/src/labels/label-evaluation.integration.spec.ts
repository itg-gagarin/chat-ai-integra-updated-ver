import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClassifierService } from '../classifier/classifier.service';
import { LabelCorrectionsService, LabelCorrectionSchema } from './label-corrections.service';
import { LabelExamplesService } from './label-examples.service';
import { LabelEvaluationService, StartEvaluationSchema } from './label-evaluation.service';
import { LabelReviewService } from './label-review.service';

/**
 * The evaluation set against a real Postgres with pgvector and migrations 023-025 applied
 * (docs/MANUAL-LABELING-PLAN.md §3.6 C). The real classifier, the real example lookup and the real
 * evaluation service; only the model and the embedding are fake. Nothing calls Anthropic or OpenRouter.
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

/** engsel (hinges) and pintu (doors) point different ways, so a lookup finds its own kind. */
const fakeVector = (text: string) => (text.includes('engsel') ? [1, 0] : text.includes('pintu') ? [0, 1] : [0.7, 0.7]);

/** The scripted model: hinges read as SUPPLIER, doors as SALES, the rest as OTHERS/unclear. */
function classification(message: string) {
  const category = /engsel/.test(message) ? 'SUPPLIER' : /pintu/.test(message) ? 'SALES' : 'OTHERS';
  return { category, language: 'id', confidence: 'high', has_cv: false, needs_manual_review: false, summary: 'x', others_reason: category === 'OTHERS' ? 'unclear' : null, flags: [], is_complaint: false };
}

const ACTOR = { id: randomUUID(), email: 'evaluation-test@example.test', name: 'Evaluation Test', role: 'SUPER_ADMIN' };

describe.skipIf(!DATABASE_URL)('the evaluation set in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let structuredChat: ReturnType<typeof vi.fn>;
  let embedRecorded: ReturnType<typeof vi.fn>;
  let evaluation: LabelEvaluationService;
  let labels: LabelCorrectionsService;
  let review: LabelReviewService;
  let script: (message: string) => ReturnType<typeof classification>;

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    // Only what each test approves takes part.
    await client.query(`UPDATE label_corrections SET status = 'rejected' WHERE status = 'approved'`);
    await client.query(`UPDATE label_evaluations SET status = 'done' WHERE status IN ('queued', 'running')`);
    const database = databaseOn(client);
    script = classification;
    embedRecorded = vi.fn(async (texts: string[]) => ({ vectors: texts.map(fakeVector), model: 'fake-model' }));
    const llm = { embeddingModel: () => 'fake-model', embedRecorded };
    const examples = new LabelExamplesService(database as never, llm as never);
    structuredChat = vi.fn(async (messages: Array<{ content: string }>, parse: (value: unknown) => unknown) => ({
      content: parse(script(messages[1]!.content.split('CURRENT MESSAGE:\n')[1] ?? '')), model: 'claude-test', usage: {},
    }));
    const registry = { activePolicy: () => ({ version: 7, source: 'DATABASE' }), getPolicy: () => ({ categories: {} }) };
    const classifier = new ClassifierService({ structuredChat } as never, registry as never, undefined, undefined, examples);
    evaluation = new LabelEvaluationService(database as never, classifier, registry as never, { findByVersion: vi.fn(), listVersions: vi.fn(async () => []) } as never, llm as never);
    review = new LabelReviewService(database as never, examples, llm as never);
    labels = new LabelCorrectionsService(database as never, { allGroups: () => [] } as never, examples);
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
    client.release();
  });

  /** One customer message per text, each corrected to `category` and approved. Returns the correction ids. */
  async function approved(entries: Array<{ text: string; category: string; others_reason?: string }>) {
    const chatbot = (await client.query<{ id: string }>(`INSERT INTO chatbots(code, name) VALUES ($1, 'Evaluation test') RETURNING id`, [`evaluation-test-${randomUUID()}`])).rows[0]!.id;
    const conversation = (await client.query<{ id: string }>(`INSERT INTO conversations(chatbot_id, channel) VALUES ($1, 'whatsapp') RETURNING id`, [chatbot])).rows[0]!.id;
    const ids: string[] = [];
    for (const [index, entry] of entries.entries()) {
      const message = randomUUID();
      await client.query(
        `INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, created_at, processed_in_message_id)
         VALUES ($1, $2, 'whatsapp', 'INBOUND', 'USER', 'text', $3, now() - interval '1 hour' + make_interval(secs => $4), $1)`,
        [message, conversation, JSON.stringify({ type: 'text', text: entry.text }), index],
      );
      await client.query(
        `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, others_reason)
         VALUES ($1, $2, 'OTHERS', 'low', 'id', 'unclear')`, [conversation, message],
      );
      await labels.label(conversation, message, LabelCorrectionSchema.parse({ category: entry.category, others_reason: entry.others_reason }), ACTOR);
      const correction = (await client.query<{ id: string }>(`SELECT id FROM label_corrections WHERE inbound_message_id = $1`, [message])).rows[0]!.id;
      await review.review(correction, 'approve', ACTOR);
      ids.push(correction);
    }
    return { conversation, ids };
  }

  const pipelineSnapshot = async () => (await client.query(
    `SELECT (SELECT count(*)::int FROM conversations) AS conversations, (SELECT count(*)::int FROM conversation_messages) AS messages,
            (SELECT md5(string_agg(row_to_json(mc)::text, ',' ORDER BY mc.id)) FROM message_categorizations mc) AS categorizations,
            (SELECT count(*)::int FROM delivery_attempts) AS deliveries`,
  )).rows[0];

  it('classifies every approved correction, never with itself as an example, and stores the results and figures', async () => {
    const { ids } = await approved([
      { text: 'kami pabrik engsel', category: 'SUPPLIER' },
      { text: 'pabrik engsel lain', category: 'SUPPLIER' },
      { text: 'mau pesan pintu', category: 'SALES' },
      { text: 'mau pesan pintu juga', category: 'HR' },
    ]);
    const before = await pipelineSnapshot();
    const run = await evaluation.start(StartEvaluationSchema.parse({}), ACTOR);
    await evaluation.whenIdle();

    const results = (await client.query(
      `SELECT correction_id, status, message_text, expected_category, predicted_category, correct, examples FROM label_evaluation_results WHERE evaluation_id = $1`, [run.id],
    )).rows;
    expect(results).toHaveLength(4);
    for (const row of results) {
      // Leave-one-out, against the real pgvector lookup.
      expect((row.examples as Array<{ id: string }>).map((example) => example.id)).not.toContain(row.correction_id);
      expect(row.message_text).not.toBe('');
    }
    // Each hinge message found the other hinge correction, and only it.
    const hinge = results.find((row) => row.correction_id === ids[0])!;
    expect((hinge.examples as Array<{ id: string }>).map((example) => example.id)).toEqual([ids[1]]);

    const detail = await evaluation.detail(run.id);
    expect(detail).toMatchObject({ status: 'done', items_done: 4, items_total: 4, policy: { kind: 'live', version: 7 } });
    expect(detail.summary.with_examples).toMatchObject({ evaluated: 4, correct: 3, accuracy: 0.75, confusion: [{ expected: 'HR', predicted: 'SALES', count: 1 }] });
    expect(detail.wrong.map((entry) => entry.correction_id)).toEqual([ids[3]]);
    // The model calls are recorded as an evaluation; nothing in a conversation moved.
    expect(structuredChat.mock.calls.every(([, , options]) => (options as { purpose: string }).purpose === 'label_evaluation')).toBe(true);
    expect(embedRecorded.mock.calls.filter(([, options]) => (options as { purpose: string }).purpose === 'label_evaluation_lookup')).toHaveLength(4);
    expect(await pipelineSnapshot()).toEqual(before);
  });

  it('compares with the previous finished run: the accuracy delta and what changed, and examples against none', async () => {
    const { ids } = await approved([{ text: 'kami pabrik engsel', category: 'SUPPLIER' }, { text: 'mau pesan pintu', category: 'SALES' }]);
    const first = await evaluation.start(StartEvaluationSchema.parse({}), ACTOR);
    await evaluation.whenIdle();
    // The model changes its mind about doors.
    script = (message) => (/pintu/.test(message) ? { ...classification(message), category: 'HR' } : classification(message));
    const second = await evaluation.start(StartEvaluationSchema.parse({ compare_without_examples: true }), ACTOR);
    await evaluation.whenIdle();
    const detail = await evaluation.detail(second.id);
    expect(detail.comparison).toMatchObject({ previous_id: first.id, accuracy_delta: -0.5, compared: 2, wrong_to_right: [] });
    expect(detail.comparison!.right_to_wrong.map((entry) => entry.correction_id)).toEqual([ids[1]]);
    expect(detail.summary.without_examples).toMatchObject({ evaluated: 2, accuracy: 0.5 });
    expect(detail).toMatchObject({ accuracy: 0.5, accuracy_without_examples: 0.5, items_total: 4 });
  });

  it('runs one at a time, enforced by the database too', async () => {
    await approved([{ text: 'kami pabrik engsel', category: 'SUPPLIER' }]);
    await client.query(`INSERT INTO label_evaluations(status, policy_kind, started_by_email) VALUES ('running', 'live', 'other@example.test')`);
    await expect(evaluation.start(StartEvaluationSchema.parse({}), ACTOR)).rejects.toThrow(/already running/);
    await client.query('SAVEPOINT duplicate');
    await expect(client.query(`INSERT INTO label_evaluations(status, policy_kind, started_by_email) VALUES ('queued', 'live', 'other@example.test')`))
      .rejects.toThrow(/label_evaluations_one_active_idx/);
    await client.query('ROLLBACK TO SAVEPOINT duplicate');
  });

  it('marks a run left running by a previous process as interrupted on boot', async () => {
    const stale = (await client.query<{ id: string }>(
      `INSERT INTO label_evaluations(status, policy_kind, started_by_email) VALUES ('running', 'live', 'other@example.test') RETURNING id`,
    )).rows[0]!.id;
    await evaluation.onApplicationBootstrap();
    expect((await client.query(`SELECT status, finished_at IS NOT NULL AS finished FROM label_evaluations WHERE id = $1`, [stale])).rows[0])
      .toEqual({ status: 'interrupted', finished: true });
  });

  it('cancels a run after the items in flight', async () => {
    await approved(Array.from({ length: 8 }, (_, index) => ({ text: `mau pesan pintu ${index}`, category: 'SALES' })));
    let started = 0;
    let runId = '';
    script = (message) => {
      started += 1;
      if (started === 2) void client.query(`UPDATE label_evaluations SET cancel_requested = true WHERE id = $1`, [runId]);
      return classification(message);
    };
    const run = await evaluation.start(StartEvaluationSchema.parse({}), ACTOR);
    runId = run.id;
    await evaluation.whenIdle();
    const detail = await evaluation.detail(run.id);
    expect(detail.status).toBe('cancelled');
    expect(detail.items_done).toBeLessThan(8);
    expect(detail.summary.with_examples?.evaluated).toBe(detail.items_done);
  });
});
