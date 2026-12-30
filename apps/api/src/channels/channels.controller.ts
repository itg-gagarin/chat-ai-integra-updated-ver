import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, Optional, Param, ParseUUIDPipe, Post, Query, Req, StreamableFile, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { scopeOf } from '../auth/departments';
import { CONVERSATION_ACTION_ROLES, Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ServiceTokenOnlyGuard } from '../auth/service-token-only.guard';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { ChannelMessageService, type AgentActor } from './channel-message.service';
import { ContactNamesService } from './contact-names.service';
import { WhatsAppStaffService } from './whatsapp-staff.service';
import { ConversationExportService } from './conversation-export.service';
import { EmailReplyService } from './email-reply.service';
import { ConversationHistoryService } from './conversation-history.service';
import { ConversationResolutionService } from './conversation-resolution.service';
import { InboundBurstService } from './inbound-burst.service';
import { WebhookSignatureGuard } from './webhook-signature.guard';

export { maskWaNumber } from './wa-number-mask';

const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** WhatsApp's own limit on a text message is 4096 characters. */
export const AGENT_REPLY_MAX_LENGTH = 4096;

export const AgentReplySchema = z.object({
  text: z.string().trim().min(1, 'Write a reply first').max(AGENT_REPLY_MAX_LENGTH),
  /** Made by the browser once per reply and reused on a retry, so a retry never sends twice. */
  client_message_id: z.string().uuid(),
});

/** RolesGuard has already refused a request without a person, so this only narrows the type. */
const WhatsappImportSchema = z.object({ mode: z.enum(['check', 'import']), include_other: z.boolean().default(false) }).strict();

function actorOf(request: { user?: AuthPrincipal }): AgentActor {
  const user = request.user;
  if (!user) throw new ForbiddenException('This action is for a signed-in user, not the service token');
  return { id: user.sub, email: user.email, name: user.name || user.email };
}

@Controller('api/v1/channels')
export class ChannelsController {
  constructor(
    private readonly messages: ChannelMessageService,
    private readonly history: ConversationHistoryService,
    private readonly bursts: InboundBurstService,
    @Optional() private readonly exports?: ConversationExportService,
    @Optional() private readonly resolutions?: ConversationResolutionService,
    @Optional() private readonly emailReplies?: EmailReplyService,
    @Optional() private readonly names?: ContactNamesService,
    @Optional() private readonly staff?: WhatsAppStaffService,
  ) {}

  /** The old intake path, kept for the gateway's service token. A person tests through Playground. */
  @Post('messages')
  @HttpCode(202)
  @UseGuards(ServiceTokenOnlyGuard)
  incoming(@Body() body: unknown) { return this.messages.accept(body); }

  @Post('webhook')
  @HttpCode(200)
  @UseGuards(WebhookSignatureGuard)
  webhook(@Headers('x-webhook-event') eventType: string | undefined, @Body() body: unknown) {
    const bodyEventType = body && typeof body === 'object' && 'event_type' in body
      ? (body as { event_type?: unknown }).event_type
      : undefined;
    if (eventType === 'test' || bodyEventType === 'test') {
      return { status: 'verified' };
    }
    console.log("Webhook ------------------>", body);
    return this.messages.accept(body);
  }

  /** Worker step 0: does this queued message process now, and together with which others. */
  @Post('internal/claim')
  @HttpCode(200)
  @UseGuards(ServiceTokenOnlyGuard)
  async claim(@Body() body: { conversation_id: string; message_id: string }) {
    // Somebody may have answered from WhatsApp itself a moment ago; then the assistant stays out.
    await this.staff?.check(body.conversation_id);
    return this.bursts.claim(body.conversation_id, body.message_id);
  }

  @Post('internal/complete')
  @UseGuards(ServiceTokenOnlyGuard)
  complete(@Body() body: Parameters<ChannelMessageService['complete']>[0]) { return this.messages.complete(body); }

  /**
   * Hands over intakes the buyer stopped answering, and archives conversations whose relay
   * window has run out. Driven by the worker on a schedule, because the forward is deferred
   * while an intake runs and nothing else would ever release it.
   */
  @Post('internal/intake/sweep')
  @HttpCode(200)
  @UseGuards(ServiceTokenOnlyGuard)
  sweepIntakes(@Body() body: { limit?: number; relay_window_hours?: number } = {}) {
    return this.messages.sweepIntakes(body ?? {});
  }

  /** Names of customers the gateway knows and the dashboard does not, from the worker's maintenance queue. */
  @Post('internal/names')
  @HttpCode(200)
  @UseGuards(ServiceTokenOnlyGuard)
  fillNames() {
    return this.names!.run();
  }

  /** What staff sent from WhatsApp itself, from the worker's maintenance queue. */
  @Post('internal/whatsapp-staff')
  @HttpCode(200)
  @UseGuards(ServiceTokenOnlyGuard)
  async readStaffMessages() {
    const read = await this.staff!.run();
    await this.staff!.advanceImport();
    return read;
  }

  /** The import of what staff sent from WhatsApp before that was read: how far it is, or how it ended. */
  @Get('whatsapp-import')
  @UseGuards(AdminGuard, RolesGuard)
  @Roles('SUPER_ADMIN')
  async whatsappImport() {
    return { data: await this.staff!.importState() };
  }

  @Post('whatsapp-import')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles('SUPER_ADMIN')
  async startWhatsappImport(@Req() request: { user?: AuthPrincipal }, @Body(new ZodBody(WhatsappImportSchema)) body: z.infer<typeof WhatsappImportSchema>) {
    return { data: await this.staff!.startImport(body, actorOf(request)) };
  }

  /** Whether the WhatsApp line is connected, from the latest gateway connection event. */
  @Get('status')
  @UseGuards(AdminGuard)
  async status() {
    return { data: await this.history.channelStatus() };
  }

  /**
   * The session list, one page at a time, with each conversation's category, PIC and delivery
   * state. Searching and the review filter run here, over every conversation, not over the page
   * the browser happens to hold.
   *
   * Every role sees the customer's full name and number (decided 2026-12-22), except in a confidential
   * category, where nobody does (2026-12-24, hidden-identity.ts); logs stay masked.
   *
   * Only the caller's departments (2026-11-19), searching by number included.
   */
  @Get('conversations')
  @UseGuards(AdminGuard)
  conversations(
    @Req() request: { user?: AuthPrincipal },
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string,
    @Query('search') search?: string,
    @Query('review_only') reviewOnly?: string,
    @Query('channel') channel?: string,
    @Query('not_answered') notAnswered?: string,
  ) {
    return this.history.list({
      status, page: Number(page), page_size: Number(pageSize), search,
      review_only: reviewOnly === 'true' || reviewOnly === '1', channel,
      not_answered: notAnswered === 'true' || notAnswered === '1',
      scope: scopeOf(request.user), reader: request.user?.sub ?? null,
    });
  }

  /** Conversations with something this account has not opened, per channel, for the menu. */
  @Get('conversation-counts')
  @UseGuards(AdminGuard)
  async conversationCounts(@Req() request: { user?: AuthPrincipal }) {
    return { data: await this.history.unreadCounts(request.user?.sub ?? null, scopeOf(request.user)) };
  }

  /** The conversation was opened, up to `message_id`. Only the reader's own mark, so every role may. */
  @Post('conversations/:id/read')
  @HttpCode(200)
  @UseGuards(AdminGuard)
  async read(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body('message_id', new ParseUUIDPipe()) messageId: string,
    @Req() request: { user?: AuthPrincipal },
  ) {
    await this.history.assertVisible(id, scopeOf(request.user));
    if (request.user) await this.history.markRead(id, request.user.sub, messageId);
    return { data: { id } };
  }

  /**
   * One conversation as an Excel file, for any admin. It leaves the dashboard
   * with the customer number and the whole chat, so each export is recorded against the admin who made it.
   */
  @Get('conversations/:id/export')
  @UseGuards(AdminGuard)
  async exportConversation(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    await this.history.assertVisible(id, scopeOf(request.user));
    const actor = request.user
      ? { id: request.user.sub, email: request.user.email }
      : { id: null, email: 'service-token' };
    const file = await this.exports!.export(id, actor);
    return new StreamableFile(file.buffer, {
      type: XLSX_CONTENT_TYPE,
      disposition: `attachment; filename="${file.filename}"`,
      length: file.buffer.length,
    });
  }

  /** One session's full thread, oldest message first, with the customer's earlier conversation named. */
  @Get('conversations/:id')
  @UseGuards(AdminGuard)
  async conversation(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    await this.history.assertVisible(id, scopeOf(request.user));
    const detail = await this.history.detail(id, scopeOf(request.user));
    // Whom a reply typed here would go to, copies included. WhatsApp answers its one number.
    if (detail.channel !== 'email') return { data: detail };
    const replyTo = await this.emailReplies?.envelope(id) ?? null;
    return { data: { ...detail, reply_to: replyTo && detail.contact.hidden ? { to: detail.contact.external_id, cc: [] } : replyTo } };
  }

  /** Who wrote a confidential conversation. Super admins only, and each look is recorded. */
  @Post('conversations/:id/identity')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles('SUPER_ADMIN')
  async identity(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    return { data: await this.history.identity(id, actorOf(request)) };
  }

  /**
   * Closing, taking over and replying are for a signed-in person in any role but VIEWER
   * (2026-10-23). The service token is refused: the worker never closes a conversation by hand.
   */
  @Post('conversations/:id/close')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles(...CONVERSATION_ACTION_ROLES)
  async closeConversation(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    await this.history.assertVisible(id, scopeOf(request.user));
    return { data: await this.messages.closeConversation(id) };
  }

  /** A person says the matter is settled (Phase 2, item 14). Only where the category has the button. */
  @Post('conversations/:id/resolve')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles(...CONVERSATION_ACTION_ROLES)
  async resolve(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    await this.history.assertVisible(id, scopeOf(request.user));
    return { data: await this.resolutions!.resolve(id, actorOf(request)) };
  }

  @Post('conversations/:id/unresolve')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles(...CONVERSATION_ACTION_ROLES)
  async unresolve(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    await this.history.assertVisible(id, scopeOf(request.user));
    return { data: await this.resolutions!.reopen(id, actorOf(request)) };
  }

  /** A person has read what the AI was unsure of: "Needs review" goes, the labels stay. Nothing is sent. */
  @Post('conversations/:id/reviewed')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles(...CONVERSATION_ACTION_ROLES)
  async reviewed(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    await this.history.assertVisible(id, scopeOf(request.user));
    return { data: await this.resolutions!.review(id, actorOf(request)) };
  }

  /** The bot stops replying and forwarding for this conversation until it is closed or handed back. */
  @Post('conversations/:id/takeover')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles(...CONVERSATION_ACTION_ROLES)
  async takeOver(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    await this.history.assertVisible(id, scopeOf(request.user));
    return { data: await this.messages.takeOverConversation(id, actorOf(request)) };
  }

  /** The assistant goes on with the customer's next message. */
  @Post('conversations/:id/hand-back')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles(...CONVERSATION_ACTION_ROLES)
  async handBack(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    await this.history.assertVisible(id, scopeOf(request.user));
    return { data: await this.messages.handBackConversation(id, actorOf(request)) };
  }

  /** A reply typed in the dashboard, sent to the customer from the business WhatsApp number. */
  @Post('conversations/:id/messages')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles(...CONVERSATION_ACTION_ROLES)
  async reply(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: { user?: AuthPrincipal },
    @Body(new ZodBody(AgentReplySchema)) body: z.infer<typeof AgentReplySchema>,
  ) {
    await this.history.assertVisible(id, scopeOf(request.user));
    return { data: await this.messages.replyAsAgent(id, body, actorOf(request)) };
  }

  /**
   * Re-forwards one inbound message whose forward is FAILED or UNROUTED, e.g. after a PIC is
   * assigned. It emails a PIC, so it sits with the other conversation actions (audit 2026-11-19).
   */
  @Post('conversations/:id/messages/:messageId/resend-forward')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles(...CONVERSATION_ACTION_ROLES)
  async resendForward(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
    @Req() request: { user?: AuthPrincipal },
  ) {
    await this.history.assertVisible(id, scopeOf(request.user));
    return { data: await this.messages.resendForward(id, messageId) };
  }
}
