import { Controller, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { MANUAL_LABEL_ROLES, Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import type { LabelActor } from './label-corrections.service';
import { LabelReviewService, type ReviewAction } from './label-review.service';

function actorOf(request: { user?: AuthPrincipal }): LabelActor {
  const user = request.user;
  if (!user) throw new ForbiddenException('This action is for a signed-in user, not the service token');
  return { id: user.sub, email: user.email, name: user.name || user.email };
}

/**
 * The "Label corrections" page (docs/MANUAL-LABELING-PLAN.md, Tahap B). Every route is super admin
 * only, reads included (§3.5: only a super admin sees the corrections page); the service token is
 * refused by RolesGuard. GET and POST only (http-methods.spec.ts).
 */
@Controller('api/v1/label-corrections')
@UseGuards(AdminGuard, RolesGuard)
@Roles(...MANUAL_LABEL_ROLES)
export class LabelReviewController {
  constructor(private readonly review: LabelReviewService) {}

  @Get()
  list(
    @Query('status') status?: string,
    @Query('id') id?: string,
    @Query('include_inactive') includeInactive?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string,
  ) {
    return this.review.list({
      status, id, include_inactive: includeInactive === 'true' || includeInactive === '1', page: Number(page), page_size: Number(pageSize),
    });
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    return this.act(id, 'approve', request);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    return this.act(id, 'reject', request);
  }

  @Post(':id/disable')
  @HttpCode(200)
  disable(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    return this.act(id, 'disable', request);
  }

  @Post(':id/enable')
  @HttpCode(200)
  enable(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    return this.act(id, 'enable', request);
  }

  private async act(id: string, action: ReviewAction, request: { user?: AuthPrincipal }) {
    return { data: await this.review.review(id, action, actorOf(request)) };
  }
}
