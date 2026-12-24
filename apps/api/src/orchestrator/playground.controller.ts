import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { PlaygroundRequestSchema } from '@integra/shared';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { storedExamples } from '../labels/label-examples.prompt';
import { ServiceTokenOnlyGuard } from '../auth/service-token-only.guard';
import { scopeOf } from '../auth/departments';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { updateRequestContext } from '../observability/request-context';
import { OrchestratorService, type ProcessInput } from './orchestrator.service';
import {
  SimActionSchema, SimAgentReplySchema, SimInboundSchema, SimProcessSchema, SimSweepSchema,
} from './playground-simulation.schema';
import { PlaygroundSimulationService, type SimActor } from './playground-simulation.service';
import {
  PLAYGROUND_CONVERSATION_ID, PlaygroundSessionSchema, advancePlaygroundSession,
  formatPlaygroundHistory, toSessionSnapshot,
} from './playground.session';

/**
 * A turn of the simulated conversation, plus everything the previous turns left behind.
 *
 * The browser holds the transcript and the session and sends both back, because the alternative —
 * a conversation row — would put a buyer who does not exist into the session list, into reporting
 * and into the intake sweeper, which would then forward the imaginary lead to a real salesperson.
 */
const PlaygroundChatSchema = PlaygroundRequestSchema.extend({
  turns: z.array(z.object({
    role: z.enum(['customer', 'assistant']),
    text: z.string().max(10000),
  })).max(60).default([]),
  session: PlaygroundSessionSchema.nullable().default(null),
});

/** Who is acting in the simulation: the signed-in admin, or "Playground" for the service token. */
function actorOf(request: { user?: AuthPrincipal }): SimActor {
  const user = request.user;
  return user
    ? { id: user.sub, email: user.email, name: user.name || user.email }
    : { id: 'playground', email: '', name: 'Playground' };
}

/**
 * Every account may use the simulation (2026-12-24). One limited to departments is not shown the
 * mailbox of a PIC, which it could not read in Settings either.
 */
export function withoutPicEmails<T>(value: T, user: AuthPrincipal | undefined): T {
  if (!user || scopeOf(user).all) return value;
  return JSON.parse(JSON.stringify(value, (key, entry) => (key === 'pic_email' ? null : entry))) as T;
}

@UseGuards(AdminGuard)
@Controller('api/v1/playground')
export class PlaygroundController {
  constructor(
    private readonly orchestrator: OrchestratorService,
    private readonly simulation: PlaygroundSimulationService,
  ) {}

  /**
   * The WhatsApp simulation (2026-10-28). Each call takes one simulated contact with all of its
   * conversations, runs the WhatsApp path's own decisions over it, and returns it changed. Nothing
   * is written to the database, nothing is queued, and nothing is sent: a reply or a forward is
   * reported as what would have gone out. The browser keeps the contacts in localStorage.
   */
  @Get('simulate/config')
  simulationConfig() { return this.simulation.config(); }

  /** A message from the simulated customer: which conversation it joins (accept). */
  @Post('simulate/inbound')
  @HttpCode(200)
  async simulateInbound(@Body(new ZodBody(SimInboundSchema)) body: z.infer<typeof SimInboundSchema>, @Req() request: { user?: AuthPrincipal }) {
    return withoutPicEmails(await this.simulation.inbound(body), request.user);
  }

  /** A burst falls due: merge, classify and plan, then complete — as the worker would. */
  @Post('simulate/process')
  @HttpCode(200)
  async simulateProcess(@Body(new ZodBody(SimProcessSchema)) body: z.infer<typeof SimProcessSchema>, @Req() request: { user?: AuthPrincipal }) {
    return withoutPicEmails(await this.simulation.process(body), request.user);
  }

  /** "Advance time": the sweeper's runs between two moments of simulated time. */
  @Post('simulate/sweep')
  @HttpCode(200)
  async simulateSweep(@Body(new ZodBody(SimSweepSchema)) body: z.infer<typeof SimSweepSchema>, @Req() request: { user?: AuthPrincipal }) {
    return withoutPicEmails(await this.simulation.sweep(body), request.user);
  }

  @Post('simulate/close')
  @HttpCode(200)
  async simulateClose(@Body(new ZodBody(SimActionSchema)) body: z.infer<typeof SimActionSchema>, @Req() request: { user?: AuthPrincipal }) {
    return withoutPicEmails(await this.simulation.close(body), request.user);
  }

  @Post('simulate/takeover')
  @HttpCode(200)
  async simulateTakeOver(@Body(new ZodBody(SimActionSchema)) body: z.infer<typeof SimActionSchema>, @Req() request: { user?: AuthPrincipal }) {
    return withoutPicEmails(await this.simulation.takeOver(body, actorOf(request)), request.user);
  }

  /** An agent reply in a taken-over simulated conversation: recorded, never sent. */
  @Post('simulate/agent-reply')
  @HttpCode(200)
  async simulateAgentReply(@Body(new ZodBody(SimAgentReplySchema)) body: z.infer<typeof SimAgentReplySchema>, @Req() request: { user?: AuthPrincipal }) {
    return withoutPicEmails(await this.simulation.agentReply(body, actorOf(request)), request.user);
  }

  /**
   * One turn of a conversation: the category, the destination PIC, and the reply the buyer would
   * get — with the checklist carried forward from the turns before it. Nothing is sent, and
   * nothing is stored.
   */
  @Post('chat')
  async chat(@Body() body: unknown) {
    const input = PlaygroundChatSchema.parse(body);
    const result = await this.orchestrator.process({
      message: input.message,
      chatbot_id: input.chatbot_id,
      // Always present, so `process` never falls back to reading a conversation for this caller.
      session: toSessionSnapshot(input.session),
      conversation_id: input.session ? PLAYGROUND_CONVERSATION_ID : undefined,
      history: formatPlaygroundHistory(input.turns),
    });
    return {
      /** What the browser must send back with the next message for the thread to continue. */
      session: advancePlaygroundSession(input.session, result.conversation, result),
      category: result.classification.category,
      language: result.classification.language,
      confidence: result.classification.confidence,
      has_cv: result.classification.has_cv,
      needs_manual_review: result.classification.needs_manual_review,
      summary: result.classification.summary,
      // The three fields that decide whether the sender hears anything back. Without them the
      // preview can show a silent OTHERS without ever saying which of the six piles it is, which
      // is the one thing someone testing the rules needs to know.
      others_reason: result.classification.others_reason,
      flags: result.classification.flags,
      is_complaint: result.classification.is_complaint,
      /** Approved corrections the classifier was shown as examples, as the pipeline stores them. */
      labelled_examples: storedExamples(result.classification),
      product_category: result.classification.product_category,
      product_confidence: result.classification.product_confidence,
      product_reason: result.classification.product_reason,
      pic: result.route.pic,
      routing_key: result.route.routing_key,
      product_group: result.route.product_group,
      product_fallback_reason: result.route.product_fallback_reason,
      desk_fallback_reason: result.route.desk_fallback_reason ?? null,
      special_action: result.route.special_action,
      auto_reply_preview: result.plan.auto_reply,
      forward: result.plan.forward,
      // Which conversation the sender would be in: collecting, handed over, or relayed. Without
      // it, a SALES preview that asks questions and forwards nothing looks like a bug.
      conversation: result.conversation,
      validation: result.validation,
      debug: input.debug ? result.debug : undefined,
    };
  }

  /** The worker's classify-and-plan step. Not for a person: the dashboard previews through `chat`. */
  @Post('internal/process')
  @UseGuards(ServiceTokenOnlyGuard)
  internal(@Body() body: ProcessInput & { channel?: string }) {
    if (body.channel) updateRequestContext({ channel: body.channel });
    return this.orchestrator.process(body);
  }
}
