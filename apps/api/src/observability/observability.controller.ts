import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { scopeOf } from '../auth/departments';
import { ServiceTokenOnlyGuard } from '../auth/service-token-only.guard';
import { AdminGuard } from '../rules/admin.guard';
import { AlertsService } from './alerts.service';
import { LangfuseService } from './langfuse.service';
import { LlmCallsService } from './llm-calls.service';

@UseGuards(AdminGuard)
@Controller('api/v1/observability')
export class ObservabilityController {
  constructor(
    private readonly calls: LlmCallsService,
    private readonly alerts: AlertsService,
    private readonly langfuse: LangfuseService,
  ) {}

  /**
   * Every model call made for one conversation, grouped per inbound message. Any admin role may
   * read it, VIEWER included, like the conversation itself. Tokens and timings only: no prompt and
   * no answer is stored. Only within the caller's departments, like the conversation.
   */
  @Get('conversations/:id/model-calls')
  async conversationCalls(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    return { data: await this.calls.forConversation(id, scopeOf(request.user)) };
  }

  /** The alarm check, every few minutes from the worker's maintenance queue. */
  @Post('internal/alerts/check')
  @HttpCode(200)
  @UseGuards(ServiceTokenOnlyGuard)
  checkAlerts() {
    return this.alerts.check();
  }

  /** Model calls not sent to Langfuse yet, once a minute from the worker. Does nothing without its keys. */
  @Post('internal/langfuse/sync')
  @HttpCode(200)
  @UseGuards(ServiceTokenOnlyGuard)
  syncLangfuse() {
    return this.langfuse.sync();
  }

  /** Daily retention of llm_calls (LLM_CALLS_RETENTION_DAYS, default 90). */
  @Post('internal/llm-calls/purge')
  @HttpCode(200)
  @UseGuards(ServiceTokenOnlyGuard)
  purgeCalls() {
    return this.calls.purge();
  }
}
