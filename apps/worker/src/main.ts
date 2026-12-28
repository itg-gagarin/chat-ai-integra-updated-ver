import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Queue, Worker, type Job } from 'bullmq';
import IORedis from 'ioredis';
import { QUEUES, IncomingMessageSchema, type IncomingMessage } from '@integra/shared';
import { createApiClient, jobCorrelationId, jobLogLine } from './api-client';
import { maintenancePath, maintenanceSchedule } from './maintenance';
import { validateRuleSources } from './rule-sources';

const connection = new IORedis(process.env.REDIS_URL ?? 'redis://redis:6379', { maxRetriesPerRequest: null });
const fetchJson = createApiClient({
  baseUrl: process.env.API_INTERNAL_URL ?? 'http://api:3000/api/v1',
  token: process.env.AI_SERVICE_TOKEN ?? '',
});

/**
 * One inbound message, one job: classify + plan, then carry the plan out. Sending stays in this
 * job rather than a separate `outgoing` consumer because the plan is ordered (auto-reply, then
 * the Exim contact card, then the forward) and each step is already idempotent per delivery kind
 * — a retry repeats only what failed, which a second queue would make harder to guarantee.
 */
type BurstClaim =
  | { action: 'skip'; reason: string }
  | { action: 'process'; message_ids: string[]; message: IncomingMessage['message']; history: string[] };

/**
 * Jobs are queued with a short delay. The claim decides whether this job runs at all: when a newer
 * message from the same customer is still waiting, this one steps aside and that job processes
 * both. The job that proceeds treats the whole burst as one message.
 */
async function processIncoming(job: Job) {
  const queued = IncomingMessageSchema.parse(job.data.payload);
  // The id the webhook was given travels on every hop, so its logs and model calls line up.
  const correlationId = jobCorrelationId(job);
  return withConversationLock(String(job.data.conversation_id), async () => {
    const claim = await fetchJson('/channels/internal/claim', { conversation_id: job.data.conversation_id, message_id: job.data.message_id }, correlationId) as BurstClaim;
    if (claim.action === 'skip') return { skipped: true, reason: claim.reason };

    const payload: IncomingMessage = { ...queued, message: claim.message };
    const result = await fetchJson('/playground/internal/process', {
      message: payload.message.text ?? `[${payload.message.type}]`, chatbot_id: 'INTEGRA_DEFAULT',
      conversation_id: job.data.conversation_id, message_id: job.data.message_id,
      history: claim.history,
      // Attachment metadata only — the classifier decides has_cv from this and never opens the file.
      attachment: {
        type: payload.message.type,
        mime_type: payload.message.mime_type ?? null,
        media_url: payload.message.media_url ?? null,
        filename: payload.message.filename ?? null,
      },
      channel: payload.channel,
      sender: { wa_number: payload.sender.id, name: payload.sender.name ?? null },
    }, correlationId);
    return fetchJson('/channels/internal/complete', { conversation_id: job.data.conversation_id, inbound_message_id: job.data.message_id, payload, result }, correlationId);
  });
}

/**
 * The clock behind the SALES intake.
 *
 * While an intake is collecting, the enquiry has deliberately not been forwarded to anyone. A
 * buyer who stops replying would therefore strand it, so the API is asked on a schedule to hand
 * over everything that has gone quiet and to archive conversations whose relay window expired.
 * Nothing here decides anything: the thresholds live in rule/sales-intake.yaml.
 *
 * The queue name is local rather than in @integra/shared because only the worker uses it, and a
 * constant added to the shared package does not reach a running container until its image is
 * rebuilt — which is exactly how a queue ends up named `undefined`.
 *
 * The same queue also runs the alarm check and the daily llm_calls retention (maintenance.ts).
 */
const MAINTENANCE_QUEUE = 'maintenance';

async function scheduleMaintenance(): Promise<Queue> {
  const queue = new Queue(MAINTENANCE_QUEUE, { connection, prefix: 'integra' });
  // A job that is gone, or runs at another interval now, stays in Redis until it is taken out.
  const schedule = maintenanceSchedule();
  for (const job of await queue.getRepeatableJobs()) {
    if (schedule[job.name as keyof typeof schedule] !== Number(job.every)) await queue.removeRepeatableByKey(job.key);
  }
  // A fixed name and repeat interval means a restart re-registers the same schedule rather than
  // stacking a second one on top of it.
  for (const [name, every] of Object.entries(schedule)) {
    await queue.add(name, {}, { repeat: { every }, removeOnComplete: 50, removeOnFail: 100 });
  }
  return queue;
}

async function withConversationLock<T>(conversationId: string, work: () => Promise<T>): Promise<T> {
  const key = `conversation-lock:${conversationId}`;
  const owner = randomUUID();
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await connection.set(key, owner, 'PX', 300_000, 'NX') === 'OK') {
      try { return await work(); }
      finally {
        await connection.eval(`if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end`, 1, key, owner);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for conversation ${conversationId}`);
}

async function start() {
  for (const source of await validateRuleSources()) {
    console.log(JSON.stringify({ level: 'info', event: 'worker_rule_source_validated', file: source.file, sha256: source.sha256 }));
  }
  const workers = [
    new Worker(QUEUES.incoming, processIncoming, { connection, prefix: 'integra', concurrency: 5 }),
    new Worker(QUEUES.ingestion, (job) => fetchJson(`/knowledge/${String(job.data.document_id)}/process`, {}, jobCorrelationId(job)), { connection, prefix: 'integra', concurrency: 2 }),
    new Worker(QUEUES.reindex, (job) => fetchJson(`/knowledge/${String(job.data.document_id)}/process`, {}, jobCorrelationId(job)), { connection, prefix: 'integra', concurrency: 1 }),
    // One at a time: two sweeps racing would try to hand over the same intake twice.
    new Worker(MAINTENANCE_QUEUE, (job) => fetchJson(maintenancePath(job.name), {}, jobCorrelationId(job)), { connection, prefix: 'integra', concurrency: 1 }),
  ];
  const maintenance = await scheduleMaintenance();
  for (const worker of workers) {
    worker.on('completed', (job) => console.log(jobLogLine('job_completed', worker.name, job)));
    worker.on('failed', (job, error) => console.error(jobLogLine('job_failed', worker.name, job, error)));
  }
  const shutdown = async () => {
    await Promise.all(workers.map((worker) => worker.close()));
    await maintenance.close();
    await connection.quit();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
  console.log(JSON.stringify({
    level: 'info', event: 'worker_started',
    queues: workers.map((worker) => worker.name), maintenance_ms: maintenanceSchedule(),
  }));
}

start().catch((error) => { console.error(error); process.exit(1); });
