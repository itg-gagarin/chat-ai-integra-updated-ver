import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { isConfidentialReply } from '../channels/email-reply.service';
import { runWithContext } from '../observability/request-context';
import { OrchestratorService } from '../orchestrator/orchestrator.service';
import { PicRegistryService } from '../pic/pic-registry.service';
import { EmailChannelService } from '../settings/email-channel.service';
import { emailTeam, replyCopies } from './email-rules';
import { emailReplyText } from './email-text';

export interface EmailPreviewInput { from_name: string; subject: string; text: string }

/**
 * "Try it" in Settings: what the assistant would do with a mail under the saved rules. It runs the
 * same path as a real one. Nothing is stored, sent or forwarded.
 */
@Injectable()
export class EmailPreviewService {
  constructor(
    private readonly orchestrator: OrchestratorService,
    private readonly channel: EmailChannelService,
    private readonly registry: PicRegistryService,
  ) {}

  async run(input: EmailPreviewInput) {
    const [{ categories }] = await Promise.all([this.channel.get(), this.channel.refreshRules()]);
    const subject = input.subject.trim();
    const result = await runWithContext({ correlation_id: randomUUID(), source: 'playground', channel: 'email' }, () => this.orchestrator.process({
      message: subject ? `Subject: ${subject}\n\n${input.text}` : input.text, session: null,
    }));
    const { classification, route, plan, conversation } = result;
    const level = categories[classification.category] ?? null;
    const reply = plan.auto_reply.send && plan.auto_reply.text
      ? emailReplyText(plan.auto_reply.text, plan.auto_reply.language, input.from_name.trim() || null, emailTeam(classification.category).signature) : null;
    return {
      category: classification.category, others_reason: classification.others_reason, flags: classification.flags, is_complaint: classification.is_complaint,
      language: classification.language, summary: classification.summary,
      /** What Settings lets this category do; null is nothing at all. */
      level, reply, generated: Boolean(plan.auto_reply.generated),
      /** Why a generated answer was replaced by the fixed one. */
      problems: result.validation.errors,
      cc: reply ? replyCopies({
        category: classification.category, routing_key: route.routing_key, pic_email: route.pic?.email ?? null,
        confidential: await isConfidentialReply(this.registry, { category: classification.category, routing_key: route.routing_key, flags: classification.flags }), except: [],
      }) : [],
      forwarded: plan.forward.send, routing_key: route.routing_key, pic_name: route.pic?.name ?? null,
      /** More answers are awaited before anyone is sent the enquiry. */
      collecting: conversation.mode === 'intake_ask',
      collected: conversation.summary ?? null,
    };
  }
}
