import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { MANUAL_LABEL_ROLES, Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import type { LabelActor } from './label-corrections.service';
import type { SuggestionInput } from './label-suggestions.logic';
import { LabelSuggestionsService, SuggestionInputSchema } from './label-suggestions.service';

function actorOf(request: { user?: AuthPrincipal }): LabelActor {
  const user = request.user;
  if (!user) throw new ForbiddenException('This action is for a signed-in user, not the service token');
  return { id: user.sub, email: user.email, name: user.name || user.email };
}

/** A suggestion id: the first 16 hex characters of the pair key's sha256. */
function suggestionId(value: string): string {
  if (!/^[0-9a-f]{16}$/.test(value)) throw new BadRequestException('Unknown suggestion id');
  return value;
}

/**
 * The Suggestions tab of "Label corrections" (docs/MANUAL-LABELING-PLAN.md, Tahap D). Super admin
 * only, reads included; the service token is refused by RolesGuard. GET and POST only. Adding
 * writes a draft policy and never publishes it.
 */
@Controller('api/v1/label-suggestions')
@UseGuards(AdminGuard, RolesGuard)
@Roles(...MANUAL_LABEL_ROLES)
export class LabelSuggestionsController {
  constructor(private readonly suggestions: LabelSuggestionsService) {}

  @Get()
  async list(@Query('include_hidden') includeHidden?: string) {
    return { data: await this.suggestions.list({ include_hidden: includeHidden === 'true' || includeHidden === '1' }) };
  }

  /** Drafts the wording with the model, on request only, and keeps it. */
  @Post(':id/wording')
  @HttpCode(200)
  async wording(@Param('id') id: string, @Req() request: { user?: AuthPrincipal }) {
    return { data: await this.suggestions.draftWording(suggestionId(id), actorOf(request)) };
  }

  /** What adding would write, and to which draft. Writes nothing. */
  @Post(':id/preview')
  @HttpCode(200)
  async preview(@Param('id') id: string, @Body(new ZodBody(SuggestionInputSchema)) body: SuggestionInput) {
    return { data: await this.suggestions.preview(suggestionId(id), body) };
  }

  /** Adds the edited suggestion to the latest draft policy, or to a new one from the live policy. */
  @Post(':id/add')
  @HttpCode(200)
  async add(@Param('id') id: string, @Body(new ZodBody(SuggestionInputSchema)) body: SuggestionInput, @Req() request: { user?: AuthPrincipal }) {
    return { data: await this.suggestions.add(suggestionId(id), body, actorOf(request)) };
  }

  @Post(':id/dismiss')
  @HttpCode(200)
  async dismiss(@Param('id') id: string, @Req() request: { user?: AuthPrincipal }) {
    return { data: await this.suggestions.dismiss(suggestionId(id), actorOf(request)) };
  }
}
