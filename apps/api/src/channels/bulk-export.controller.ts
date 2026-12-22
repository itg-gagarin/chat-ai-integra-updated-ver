import { Body, Controller, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, StreamableFile, UseGuards } from '@nestjs/common';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ServiceTokenOnlyGuard } from '../auth/service-token-only.guard';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { BulkExportSchema, BulkExportService, type BulkExportActor, type BulkExportInput } from './bulk-export.service';

const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function actorOf(request: { user?: AuthPrincipal }): BulkExportActor {
  if (!request.user) throw new ForbiddenException('This action is for a signed-in user, not the service token');
  return { id: request.user.sub, email: request.user.email };
}

/** Settings → Exports (Phase 2, item 11). Super admin only, reads included. */
@Controller('api/v1/bulk-exports')
@UseGuards(AdminGuard, RolesGuard)
@Roles('SUPER_ADMIN')
export class BulkExportController {
  constructor(private readonly exports: BulkExportService) {}

  @Get()
  async list(@Req() request: { user?: AuthPrincipal }) {
    return { data: await this.exports.list(actorOf(request)) };
  }

  /** Reads only; a POST because the filters are the same body the export takes. */
  @Post('preview')
  @HttpCode(200)
  async preview(@Body(new ZodBody(BulkExportSchema)) input: BulkExportInput) {
    return { data: await this.exports.preview(input) };
  }

  @Post()
  @HttpCode(202)
  async start(@Body(new ZodBody(BulkExportSchema)) input: BulkExportInput, @Req() request: { user?: AuthPrincipal }) {
    return { data: await this.exports.start(input, actorOf(request)) };
  }

  @Get(':id/file')
  async file(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: { user?: AuthPrincipal }) {
    const file = await this.exports.file(id, actorOf(request));
    return new StreamableFile(file.buffer, { type: XLSX_CONTENT_TYPE, disposition: `attachment; filename="${file.filename}"`, length: file.buffer.length });
  }
}

@Controller('api/v1/bulk-exports/internal')
@UseGuards(AdminGuard, ServiceTokenOnlyGuard)
export class BulkExportJobController {
  constructor(private readonly exports: BulkExportService) {}

  @Post('expire')
  @HttpCode(200)
  expire() { return this.exports.expire(); }
}
