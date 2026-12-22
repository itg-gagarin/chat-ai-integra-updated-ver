import { Body, Controller, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { MANUAL_LABEL_ROLES, Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import type { LabelActor } from './label-corrections.service';
import { LabelEvaluationService, StartEvaluationSchema, type StartEvaluationInput } from './label-evaluation.service';

function actorOf(request: { user?: AuthPrincipal }): LabelActor {
  const user = request.user;
  if (!user) throw new ForbiddenException('This action is for a signed-in user, not the service token');
  return { id: user.sub, email: user.email, name: user.name || user.email };
}

/**
 * The Evaluation tab of "Label corrections" (docs/MANUAL-LABELING-PLAN.md, Tahap C). Super admin
 * only, reads included; the service token is refused by RolesGuard. GET and POST only.
 */
@Controller('api/v1/label-evaluations')
@UseGuards(AdminGuard, RolesGuard)
@Roles(...MANUAL_LABEL_ROLES)
export class LabelEvaluationController {
  constructor(private readonly evaluations: LabelEvaluationService) {}

  /** The live policy, the drafts to choose from, the cap, and the run in progress if there is one. */
  @Get('options')
  async options() {
    return { data: await this.evaluations.options() };
  }

  /** Calls, embeddings and tokens a run would cost, for the confirmation before it starts. */
  @Post('estimate')
  @HttpCode(200)
  async estimate(@Body(new ZodBody(StartEvaluationSchema)) body: StartEvaluationInput) {
    return { data: await this.evaluations.estimate(body) };
  }

  @Get()
  async list() {
    return { data: await this.evaluations.list() };
  }

  /** Starts a run in the background. 409 while another is queued or running. */
  @Post()
  @HttpCode(202)
  async start(@Body(new ZodBody(StartEvaluationSchema)) body: StartEvaluationInput, @Req() request: { user?: AuthPrincipal }) {
    return { data: await this.evaluations.start(body, actorOf(request)) };
  }

  @Get(':id')
  async detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return { data: await this.evaluations.detail(id) };
  }

  /** Stops the run after the items in flight. */
  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    return { data: await this.evaluations.cancel(id, actorOf(request)) };
  }
}
