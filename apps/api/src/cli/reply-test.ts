import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Runs the reply test (docs/AI-QUALITY-PLAN.md, step 5) with the live rules and a model:
 *
 *   pnpm --filter @integra/api eval:replies
 *   pnpm --filter @integra/api eval:replies --model <chat model> --classifier <classifier model>
 *   pnpm --filter @integra/api eval:replies --only buyer --out /tmp/replies.json
 *
 * It uses the playground's simulation, so nothing is sent or stored as a conversation. It does call
 * the model, at the usual price: about two calls a turn. Needs a build, the database and the key.
 */
const flag = (name: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
};

async function main() {
  for (const path of ['../../.env', '.env']) config({ path: resolve(process.cwd(), path), quiet: true });
  // Set before the application is loaded: the providers read them as they start.
  if (flag('model')) { process.env.ANTHROPIC_MODEL = flag('model'); process.env.REPLY_MODEL_FROM_ENV = 'true'; }
  if (flag('classifier')) process.env.ANTHROPIC_CLASSIFIER_MODEL = flag('classifier');
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set: without a model every reply is the fallback text');

  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../app.module');
  const { PlaygroundSimulationService } = await import('../orchestrator/playground-simulation.service');
  const { SimContactSchema } = await import('../orchestrator/playground-simulation.schema');
  const { judge } = await import('../reply-test/judge');
  const { REPLY_SITUATIONS } = await import('../reply-test/situations');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  await app.init();
  const simulation = app.get(PlaygroundSimulationService, { strict: false });
  const situations = REPLY_SITUATIONS.filter(({ id }) => id.includes(flag('only') ?? ''));

  const run = async (situation: (typeof REPLY_SITUATIONS)[number]) => {
    try {
      let contact = SimContactSchema.parse({ id: randomUUID(), name: 'Uji balasan', number: '620000000001', conversations: [] });
      let swept: string | null = null;
      let turn = { category: null as string | null, reply: '', forwarded: false };
      const start = Date.now();
      for (const [index, text] of situation.says.entries()) {
        const at = new Date(start + index * 60_000).toISOString();
        const inbound = await simulation.inbound({ contact, text, at, swept_until: swept });
        const message_id = inbound.report.message_id;
        const done = await simulation.process({ contact: inbound.contact, conversation_id: inbound.report.conversation_id, message_id, now: at, swept_until: inbound.swept_until });
        contact = done.contact;
        swept = done.swept_until;
        const messages = contact.conversations.flatMap((conversation) => conversation.messages);
        const result = messages.find((message) => message.id === message_id)?.result;
        turn = {
          category: result?.category ?? null,
          reply: messages.filter((message) => message.kind === 'assistant' && message.reply_to === message_id).map((message) => message.text).join('\n'),
          forwarded: result?.forward?.status === 'SENT',
        };
      }
      return { id: situation.id, says: situation.says, ...turn, wrong: judge(situation, turn) };
    } catch (error) {
      return { id: situation.id, says: situation.says, category: null, reply: '', forwarded: false, wrong: [`failed: ${error instanceof Error ? error.message : String(error)}`] };
    }
  };

  const queue = [...situations];
  const results: Array<Awaited<ReturnType<typeof run>>> = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) results.push(await run(next));
  }));
  await app.close();

  results.sort((a, b) => situations.findIndex(({ id }) => id === a.id) - situations.findIndex(({ id }) => id === b.id));
  for (const result of results) {
    console.log(`${result.wrong.length ? 'WRONG' : 'ok   '} ${result.id}${result.wrong.length ? `\n      ${result.wrong.join('; ')}\n      reply: ${result.reply.replace(/\s+/g, ' ') || '(none)'}` : ''}`);
  }
  const right = results.filter((result) => !result.wrong.length).length;
  console.log(`\n${right} of ${results.length} right, chat model ${process.env.ANTHROPIC_MODEL ?? 'default'}, classifier ${process.env.ANTHROPIC_CLASSIFIER_MODEL ?? 'same'}`);
  const out = flag('out');
  if (out) writeFileSync(out, JSON.stringify(results, null, 2));
  process.exitCode = right === results.length ? 0 : 1;
}

main().then(() => process.exit()).catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
