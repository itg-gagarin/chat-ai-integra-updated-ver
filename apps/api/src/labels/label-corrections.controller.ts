import { Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { scopeOf } from '../auth/departments';
import { LABEL_MESSAGE_ROLES, Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ConversationHistoryService } from '../channels/conversation-history.service';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { LabelCorrectionSchema, LabelCorrectionsService, type LabelActor, type LabelCorrectionInput, type LabelResult } from './label-corrections.service';

/** RolesGuard has already refused a request without a person; this only narrows the type. */
function actorOf(request: { user?: AuthPrincipal }): LabelActor {
  const user = request.user;
  if (!user) throw new ForbiddenException('This action is for a signed-in user, not the service token');
  return { id: user.sub, email: user.email, name: user.name || user.email, role: user.role };
}

/**
 * Manual labels (docs/MANUAL-LABELING-PLAN.md, Tahap A). Kept out of ChannelsController on purpose.
 *
 * Labelling is for whoever may answer the conversation, checked on the server: AdminGuard says who the caller is, RolesGuard
 * refuses every other role and the service token. The API speaks only GET and POST
 * (http-methods.spec.ts), so the undo is `POST …/label/undo` rather than `DELETE …/label`.
 *
 * The "Manually labelled" list filter is read-only and open to every admin role, like the list
 * itself. It is served here because the list's own route lives in ChannelsController.
 */
@Controller('api/v1/channels')
@UseGuards(AdminGuard)
export class LabelCorrectionsController {
  constructor(
    private readonly labels: LabelCorrectionsService,
    private readonly history: ConversationHistoryService,
  ) {}

  /**
   * The Conversations list narrowed to conversations with at least one manual label. Same
   * parameters, paging, masking and department scope as `GET conversations`.
   */
  @Get('manually-labelled-conversations')
  manuallyLabelled(
    @Req() request: { user?: AuthPrincipal },
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string,
    @Query('search') search?: string,
    @Query('review_only') reviewOnly?: string,
    @Query('channel') channel?: string,
  ) {
    return this.history.list({
      status, page: Number(page), page_size: Number(pageSize), search,
      review_only: reviewOnly === 'true' || reviewOnly === '1',
      manual_only: true, channel,
      scope: scopeOf(request.user), reader: request.user?.sub ?? null,
    });
  }

  /** Categories, OTHERS reasons and the live policy's active product groups, for the dialog. */
  @Get('label-options')
  @UseGuards(RolesGuard)
  @Roles(...LABEL_MESSAGE_ROLES)
  options() {
    return { data: this.labels.options() };
  }

  /** Puts a human label on one customer message (the burst anchor). Label only: nothing is sent. */
  @Post('conversations/:id/messages/:messageId/label')
  @UseGuards(RolesGuard)
  @Roles(...LABEL_MESSAGE_ROLES)
  @HttpCode(200)
  async label(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
    @Req() request: { user?: AuthPrincipal },
    @Body(new ZodBody(LabelCorrectionSchema)) body: LabelCorrectionInput,
  ) {
    await this.history.assertVisible(id, scopeOf(request.user));
    return this.withVisible(id, request.user, await this.labels.label(id, messageId, body, actorOf(request)));
  }

  /** "Undo correction": the AI's own label comes back exactly as it was. */
  @Post('conversations/:id/messages/:messageId/label/undo')
  @UseGuards(RolesGuard)
  @Roles(...LABEL_MESSAGE_ROLES)
  @HttpCode(200)
  async undo(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
    @Req() request: { user?: AuthPrincipal },
  ) {
    await this.history.assertVisible(id, scopeOf(request.user));
    return this.withVisible(id, request.user, await this.labels.undo(id, messageId, actorOf(request)));
  }

  /** A new label can move the conversation to a department the caller does not see: the page then leaves it. */
  private async withVisible(id: string, user: AuthPrincipal | undefined, result: LabelResult) {
    const visible = await this.history.assertVisible(id, scopeOf(user)).then(() => true, (error: unknown) => {
      if (error instanceof NotFoundException) return false;
      throw error;
    });
    return { data: { ...result, visible } };
  }
}
