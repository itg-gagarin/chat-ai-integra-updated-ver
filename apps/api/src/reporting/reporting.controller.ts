import { Controller, ForbiddenException, Get, HttpCode, Optional, Post, Query, Req, StreamableFile, UseGuards } from '@nestjs/common';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { scopeOf } from '../auth/departments';
import { ServiceTokenOnlyGuard } from '../auth/service-token-only.guard';
import { LangfuseService } from '../observability/langfuse.service';
import { AdminGuard } from '../rules/admin.guard';
import { ModelUsageService } from './model-usage.service';
import { OperationsOverviewService } from './operations-overview.service';
import { ReportExportService } from './report-export.service';
import { ReportingService } from './reporting.service';
import { TopicSorterService } from './topic-sorter.service';

@UseGuards(AdminGuard)
@Controller('api/v1/reporting')
export class ReportingController {
  constructor(
    private readonly reporting: ReportingService,
    private readonly operations: OperationsOverviewService,
    private readonly models: ModelUsageService,
    private readonly langfuse: LangfuseService,
    @Optional() private readonly topics?: TopicSorterService,
    @Optional() private readonly files?: ReportExportService,
  ) {}

  /** Over the caller's departments only (Tahap 3 of docs/DEPARTMENT-SCOPING-PLAN.md). */
  @Get('summary')
  async summary(@Req() request: { user?: AuthPrincipal }, @Query('days') days?: string) {
    return { data: await this.reporting.summary(days ? Number(days) : 30, scopeOf(request.user)) };
  }

  /** The summary as an Excel file or a PDF, over the caller's departments, or one of them. Reads only, so it is a GET. */
  @Get('export')
  async export(@Req() request: { user?: AuthPrincipal }, @Query() query: { format?: string; days?: string; department?: string; lang?: string }) {
    const file = await this.files!.export(request.user, query);
    return new StreamableFile(file.buffer, { type: file.type, disposition: `attachment; filename="${file.filename}"`, length: file.buffer.length });
  }

  /** Today's traffic, the sessions in flight, and what went wrong in the last 24 hours, in the caller's departments. */
  @Get('overview')
  async overview(@Req() request: { user?: AuthPrincipal }) {
    return { data: await this.operations.overview(scopeOf(request.user)) };
  }

  /**
   * Model calls and tokens over the same window as the summary, per day, purpose and model. Only
   * for a caller without a department limit: the cost is the whole assistant's and cannot be split
   * by department (Tahap 3).
   */
  @Get('model-usage')
  async modelUsage(@Req() request: { user?: AuthPrincipal }, @Query('days') days?: string) {
    if (!scopeOf(request.user).all) throw new ForbiddenException('Model usage is only for accounts without a department limit');
    return { data: await this.models.usage(days ? Number(days) : 30) };
  }

  /** What those calls cost, as Langfuse prices them. Its own request, so a slow Langfuse holds nothing else up. */
  @Get('ai-cost')
  async aiCost(@Req() request: { user?: AuthPrincipal }, @Query('days') days?: string) {
    if (!scopeOf(request.user).all) throw new ForbiddenException('Model usage is only for accounts without a department limit');
    return { data: await this.langfuse.cost(days ? Number(days) : 30) };
  }

  /** Conversations without a topic, a few at a time, from the worker's maintenance queue. */
  @Post('internal/topics')
  @HttpCode(200)
  @UseGuards(ServiceTokenOnlyGuard)
  sortTopics() {
    return this.topics!.run();
  }
}
