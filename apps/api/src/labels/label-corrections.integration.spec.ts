import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { KEEP_MANUAL_LABEL } from '../channels/channel-message.service';
import { ConversationHistoryService } from '../channels/conversation-history.service';
import { conversationFactsCte } from '../reporting/conversation-facts.sql';
import { LabelCorrectionsService, LabelCorrectionSchema } from './label-corrections.service';

/**
 * Manual labels against a real Postgres with migration 023 applied (docs/MANUAL-LABELING-PLAN.md
 * §3.6): the reports' facts and the Conversations list read the manual label, a labelled message
 * is no longer in review, an undo restores the AI label, and the conversation itself is untouched.
 *
 * Opt-in, because it needs a database: set TEST_DATABASE_URL, e.g. inside the api container
 *   TEST_DATABASE_URL=postgresql://integra:integra@postgres:5432/integra_ai npx vitest run src/labels
 * Every test runs in a transaction that is rolled back, so nothing is left behind. Nothing here
 * sends anything: the services under test only read and write the database.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

/** A DatabaseService over one client: `transaction` becomes a savepoint inside the test's transaction. */
function databaseOn(client: PoolClient) {
  return {
    query: (text: string, values: unknown[] = []) => client.query(text, values),
    async transaction<T>(work: (inner: PoolClient) => Promise<T>): Promise<T> {
      await client.query('SAVEPOINT label_work');
      try {
        const result = await work(client);
        // What COMMIT would check: the deferred superseded_by foreign key.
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

const ACTOR = { id: randomUUID(), email: 'label-test@example.test', name: 'Label Test', role: 'SUPER_ADMIN' };
const FACTS = `WITH ${conversationFactsCte("now() - interval '1 day'")} SELECT id, category, others_reason, needs_review, held_back FROM facts WHERE id = $1`;

describe.skipIf(!DATABASE_URL)('manual labels in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let database: ReturnType<typeof databaseOn>;
  let labels: LabelCorrectionsService;
  let history: ConversationHistoryService;

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    database = databaseOn(client);
    labels = new LabelCorrectionsService(database as never, { allGroups: () => [{ code: 'DOORS', label: 'Doors', active: true }] } as never);
    history = new ConversationHistoryService(database as never);
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
    client.release();
  });

  /**
   * One conversation: a greeting, then a message the classifier could not place (the opening, in
   * review), then a two-bubble burst anchored on its second bubble.
   */
  async function seed(options: { status?: string; matter?: string | null } = {}) {
    const chatbot = (await client.query<{ id: string }>(
      `INSERT INTO chatbots(code, name) VALUES ($1, 'Label test') RETURNING id`, [`label-test-${randomUUID()}`],
    )).rows[0]!.id;
    const contact = (await client.query<{ id: string }>(
      `INSERT INTO contacts(channel, external_id) VALUES ('whatsapp', $1) RETURNING id`, [`62800${Math.floor(Math.random() * 1e7)}`],
    )).rows[0]!.id;
    const state = options.matter
      ? { matter: { category: options.matter, routing_key: options.matter, pic_id: null, pic_name: 'Desk', handed_over_at: new Date().toISOString() } }
      : {};
    const conversation = (await client.query<{ id: string }>(
      `INSERT INTO conversations(chatbot_id, contact_id, channel, status, conversation_state) VALUES ($1, $2, 'whatsapp', $3, $4) RETURNING id`,
      [chatbot, contact, options.status ?? 'AI_ACTIVE', JSON.stringify(state)],
    )).rows[0]!.id;
    const message = async (offsetSeconds: number, text: string, anchor?: string) => {
      const id = randomUUID();
      await client.query(
        `INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, created_at, processed_in_message_id)
         VALUES ($1, $2, 'whatsapp', 'INBOUND', 'USER', 'text', $3, now() - interval '1 hour' + make_interval(secs => $4), $5)`,
        [id, conversation, JSON.stringify({ type: 'text', text }), offsetSeconds, anchor ?? id],
      );
      return id;
    };
    const categorize = (id: string, category: string, othersReason: string | null, review: boolean, confidence = 'low', labelSource = 'classifier') => client.query(
      `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, needs_manual_review, others_reason,
         label_source, auto_reply_status, forward_status, routing_key)
       VALUES ($1, $2, $3, $4, 'id', $5, $6, $7, 'SENT', 'SKIPPED', $3)`,
      [conversation, id, category, confidence, review, othersReason, labelSource],
    );
    const greeting = await message(0, 'halo');
    await categorize(greeting, 'OTHERS', 'greeting', false, 'high');
    const unclear = await message(10, 'mau tanya soal itu, hubungi 0812 0000 0001');
    await categorize(unclear, 'OTHERS', 'unclear', true);
    // The anchor is written first: the earlier bubble's processed_in_message_id points at it.
    const anchor = await message(25, 'email saya budi@example.test');
    const first = await message(20, 'satu lagi', anchor);
    await categorize(anchor, 'OTHERS', 'unclear', true, 'low', 'conversation');
    return { conversation, greeting, unclear, burstFirst: first, anchor };
  }

  const facts = async (conversation: string) => (await client.query(FACTS, [conversation])).rows[0];
  const listed = async (conversation: string, manualOnly = false) =>
    (await history.list({ page_size: 100, manual_only: manualOnly, scope: { all: true } })).data.find((row) => row.id === conversation);
  const snapshot = async (conversation: string) => (await client.query(
    `SELECT c.status, c.conversation_state,
            (SELECT count(*)::int FROM delivery_attempts) AS deliveries,
            (SELECT count(*)::int FROM conversation_messages WHERE conversation_id = c.id) AS messages,
            (SELECT json_agg(json_build_object('id', mc.inbound_message_id, 'forward', mc.forward_status, 'reply', mc.auto_reply_status,
               'pic', mc.pic_id, 'routing', mc.routing_key) ORDER BY mc.inbound_message_id)
               FROM message_categorizations mc WHERE mc.conversation_id = c.id) AS pipeline
     FROM conversations c WHERE c.id = $1`, [conversation],
  )).rows[0];
  const categorizationOf = async (message: string) => (await client.query(
    `SELECT category, others_reason, product_category, confidence, label_source, needs_manual_review FROM message_categorizations WHERE inbound_message_id = $1`,
    [message],
  )).rows[0];

  it('puts the manual label on the conversation in the reports and the list, out of review', async () => {
    const seeded = await seed();
    expect(await facts(seeded.conversation)).toMatchObject({ category: 'OTHERS', others_reason: 'unclear', needs_review: true });
    expect(await listed(seeded.conversation)).toMatchObject({ category: 'OTHERS', needs_manual_review: true, manually_labelled: false });
    expect(await listed(seeded.conversation, true)).toBeUndefined();

    await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'SUPPLIER' }), ACTOR);

    expect(await facts(seeded.conversation)).toMatchObject({ category: 'SUPPLIER', needs_review: false });
    expect(await listed(seeded.conversation)).toMatchObject({ category: 'SUPPLIER', needs_manual_review: false, manually_labelled: true });
    expect(await listed(seeded.conversation, true)).toMatchObject({ id: seeded.conversation, category: 'SUPPLIER' });
    const thread = await history.detail(seeded.conversation);
    expect(thread.messages.find((message) => message.id === seeded.unclear)!.categorization).toMatchObject({
      category: 'SUPPLIER', label_source: 'manual', needs_manual_review: false,
      manual_label: { status: 'pending', labelled_by: { email: ACTOR.email, name: ACTOR.name }, ai: { category: 'OTHERS', others_reason: 'unclear', confidence: 'low' } },
    });
  });

  it('lets staff correct an ordinary conversation, and leaves a report of misconduct to a super admin', async () => {
    const staff = { ...ACTOR, role: 'ANALYST' };
    const hr = LabelCorrectionSchema.parse({ category: 'HR' });
    const ordinary = await seed();
    await expect(labels.label(ordinary.conversation, ordinary.unclear, hr, staff)).resolves.toMatchObject({ category: 'HR' });
    await expect(labels.undo(ordinary.conversation, ordinary.unclear, staff)).resolves.toMatchObject({ category: 'OTHERS' });

    // The report is another message of the same conversation: moving any of them could move it all.
    const report = await seed();
    await client.query(`UPDATE message_categorizations SET category = 'HR', others_reason = NULL, flags = '{misconduct_report}' WHERE inbound_message_id = $1`, [report.unclear]);
    for (const message of [report.unclear, report.anchor]) {
      await expect(labels.label(report.conversation, message, LabelCorrectionSchema.parse({ category: 'SALES' }), staff)).rejects.toThrow('confidential report');
    }
    await expect(labels.label(report.conversation, report.unclear, LabelCorrectionSchema.parse({ category: 'SALES' }), ACTOR)).resolves.toMatchObject({ category: 'SALES' });
  });

  /** The conversation's category as the reports count it, after checking the list says the same. */
  const category = async (conversation: string) => {
    const reported = await facts(conversation);
    const shown = await listed(conversation);
    expect(shown?.category, 'the list and the reports agree').toBe(reported.category);
    expect(shown?.needs_manual_review, 'the list and the reports agree on review').toBe(reported.needs_review);
    return reported.category as string;
  };
  /** Puts an AI label on one seeded message, as the pipeline would have stored it. */
  const aiLabels = (message: string, label: { category: string; others_reason?: string | null; label_source?: string; forward?: string }) => client.query(
    `UPDATE message_categorizations SET category = $2, others_reason = $3, confidence = 'high', needs_manual_review = false,
       label_source = $4, forward_status = $5, routing_key = $2
     WHERE inbound_message_id = $1`,
    [message, label.category, label.others_reason ?? null, label.label_source ?? 'classifier', label.forward ?? 'SKIPPED'],
  );

  describe('the conversation category once a message is labelled by hand', () => {
    it('1. stays SALES when the trailing quiet follow-up of a Sales matter is relabelled OTHERS/greeting', async () => {
      const seeded = await seed({ status: 'HANDED_OVER', matter: 'SALES' });
      await aiLabels(seeded.unclear, { category: 'SALES', forward: 'SENT' });
      // "ok terima kasih" after the handover: SALES, taken from the conversation, not forwarded.
      await aiLabels(seeded.anchor, { category: 'SALES', label_source: 'conversation' });
      const before = await facts(seeded.conversation);
      expect(await category(seeded.conversation)).toBe('SALES');
      await labels.label(seeded.conversation, seeded.anchor, LabelCorrectionSchema.parse({ category: 'OTHERS', others_reason: 'greeting' }), ACTOR);
      expect(await category(seeded.conversation)).toBe('SALES');
      // 4. Undo gives back exactly what was there before.
      await labels.undo(seeded.conversation, seeded.anchor, ACTOR);
      expect(await facts(seeded.conversation)).toEqual(before);
      expect(await category(seeded.conversation)).toBe('SALES');
    });

    it('2. becomes OTHERS when its only SALES message, already forwarded under a SALES matter, is relabelled OTHERS/spam', async () => {
      const seeded = await seed({ status: 'HANDED_OVER', matter: 'SALES' });
      await aiLabels(seeded.unclear, { category: 'SALES', forward: 'SENT' });
      const before = await facts(seeded.conversation);
      expect(await category(seeded.conversation)).toBe('SALES');
      await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'OTHERS', others_reason: 'spam' }), ACTOR);
      expect(await category(seeded.conversation)).toBe('OTHERS');
      expect(await facts(seeded.conversation)).toMatchObject({ others_reason: 'spam', needs_review: false });
      await labels.undo(seeded.conversation, seeded.unclear, ACTOR);
      expect(await facts(seeded.conversation)).toEqual(before);
    });

    it('3. becomes SUPPLIER when a message of an OTHERS conversation is relabelled SUPPLIER, with or without an OTHERS matter', async () => {
      for (const options of [{}, { status: 'HANDED_OVER', matter: 'OTHERS' }]) {
        const seeded = await seed(options);
        const before = await facts(seeded.conversation);
        expect(await category(seeded.conversation)).toBe('OTHERS');
        await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'SUPPLIER' }), ACTOR);
        expect(await category(seeded.conversation)).toBe('SUPPLIER');
        await labels.undo(seeded.conversation, seeded.unclear, ACTOR);
        expect(await facts(seeded.conversation)).toEqual(before);
        expect(await category(seeded.conversation)).toBe('OTHERS');
      }
    });

    it('is SALES while an intake runs and no message carries a business label', async () => {
      const seeded = await seed({ status: 'INTAKE' });
      await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'OTHERS', others_reason: 'spam' }), ACTOR);
      expect(await category(seeded.conversation)).toBe('SALES');
    });

    it('takes the newest business label by arrival, not the newest correction', async () => {
      const seeded = await seed({ status: 'HANDED_OVER', matter: 'SALES' });
      await labels.label(seeded.conversation, seeded.anchor, LabelCorrectionSchema.parse({ category: 'JOB' }), ACTOR);
      await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'HR' }), ACTOR);
      expect(await category(seeded.conversation)).toBe('JOB');
    });
  });

  it('takes the reason of a manual OTHERS label for the OTHERS breakdown', async () => {
    const seeded = await seed();
    await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'OTHERS', others_reason: 'spam' }), ACTOR);
    expect(await facts(seeded.conversation)).toMatchObject({ category: 'OTHERS', others_reason: 'spam', needs_review: false });
  });

  it('changes nothing but the label: no status, matter, routing, forward or message', async () => {
    const seeded = await seed({ status: 'HANDED_OVER', matter: 'SALES' });
    const before = await snapshot(seeded.conversation);
    await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'SALES', product_category: 'DOORS' }), ACTOR);
    await labels.label(seeded.conversation, seeded.anchor, LabelCorrectionSchema.parse({ category: 'JOB' }), ACTOR);
    await labels.undo(seeded.conversation, seeded.anchor, ACTOR);
    expect(await snapshot(seeded.conversation)).toEqual(before);
  });

  it('stores the whole burst, masked, and refuses the bubble that is not the anchor', async () => {
    const seeded = await seed();
    await labels.label(seeded.conversation, seeded.anchor, LabelCorrectionSchema.parse({ category: 'JOB' }), ACTOR);
    const stored = (await client.query(`SELECT message_text, ai_label_source FROM label_corrections WHERE inbound_message_id = $1`, [seeded.anchor])).rows[0];
    expect(stored).toEqual({ message_text: 'satu lagi\nemail saya [email]', ai_label_source: 'conversation' });
    await expect(labels.label(seeded.conversation, seeded.burstFirst, LabelCorrectionSchema.parse({ category: 'JOB' }), ACTOR))
      .rejects.toThrow(/classified together with a later message/);
    expect(await facts(seeded.conversation)).toMatchObject({ category: 'JOB' });
  });

  it('keeps a relayed follow-up held back after a person relabels it, so the forward rate does not move', async () => {
    const seeded = await seed({ status: 'HANDED_OVER', matter: 'SALES' });
    // Every message a quiet follow-up: labelled from the conversation, deliberately not forwarded.
    await client.query(`UPDATE message_categorizations SET label_source = 'conversation' WHERE conversation_id = $1`, [seeded.conversation]);
    expect(await facts(seeded.conversation)).toMatchObject({ held_back: true });
    await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'SUPPLIER' }), ACTOR);
    expect(await facts(seeded.conversation)).toMatchObject({ category: 'SUPPLIER', held_back: true });
  });

  it('answers 404 for a message from another conversation', async () => {
    const one = await seed();
    const other = await seed();
    await expect(labels.label(one.conversation, other.unclear, LabelCorrectionSchema.parse({ category: 'HR' }), ACTOR)).rejects.toThrow(/is not in conversation/);
  });

  it('supersedes an earlier correction, keeping one active row and the AI label', async () => {
    const seeded = await seed();
    await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'SALES' }), ACTOR);
    await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'SUPPLIER' }), ACTOR);
    const rows = (await client.query(
      `SELECT id, superseded_by, undone_at, ai_category, human_category FROM label_corrections WHERE inbound_message_id = $1 ORDER BY created_at, human_category`,
      [seeded.unclear],
    )).rows;
    expect(rows).toHaveLength(2);
    const active = rows.filter((row) => !row.superseded_by && !row.undone_at);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ ai_category: 'OTHERS', human_category: 'SUPPLIER' });
    expect(rows.find((row) => row.superseded_by)!.superseded_by).toBe(active[0]!.id);
  });

  it('restores the AI label exactly on undo, and the conversation is back in review', async () => {
    const seeded = await seed();
    const original = await categorizationOf(seeded.unclear);
    const factsBefore = await facts(seeded.conversation);
    await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'SALES', product_category: 'DOORS' }), ACTOR);
    await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'EXIM' }), ACTOR);
    await labels.undo(seeded.conversation, seeded.unclear, ACTOR);
    expect(await categorizationOf(seeded.unclear)).toEqual(original);
    expect(await facts(seeded.conversation)).toEqual(factsBefore);
    expect(await listed(seeded.conversation)).toMatchObject({ category: 'OTHERS', needs_manual_review: true, manually_labelled: false });
    await expect(labels.undo(seeded.conversation, seeded.unclear, ACTOR)).rejects.toThrow(/no manual label/);
  });

  it('keeps the manual label when the pipeline writes the categorization again', async () => {
    const seeded = await seed();
    await labels.label(seeded.conversation, seeded.unclear, LabelCorrectionSchema.parse({ category: 'HR' }), ACTOR);
    // The pipeline's own upsert clause, run for real.
    const keep = KEEP_MANUAL_LABEL;
    await client.query(
      `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, needs_manual_review, others_reason, label_source)
       VALUES ($1, $2, 'OTHERS', 'low', 'id', true, 'unclear', 'classifier')
       ON CONFLICT (inbound_message_id) DO UPDATE SET ${keep('label_source')}, ${keep('category')}, ${keep('confidence')},
         ${keep('needs_manual_review')}, ${keep('product_category')}, ${keep('others_reason')}`,
      [seeded.conversation, seeded.unclear],
    );
    expect(await categorizationOf(seeded.unclear)).toMatchObject({ category: 'HR', label_source: 'manual', needs_manual_review: false });
  });
});
