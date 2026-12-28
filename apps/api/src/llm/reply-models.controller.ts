import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import type { z } from 'zod';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { ReplyModelSchema, ReplyModelsService } from './reply-models.service';

/** The model behind the replies: read by any admin, changed by SUPER_ADMIN, because it changes the cost. */
@UseGuards(AdminGuard, RolesGuard)
@Controller('api/v1/settings/reply-models')
export class ReplyModelsController {
  constructor(private readonly models: ReplyModelsService) {}

  @Get()
  async get() { return { data: await this.models.get() }; }

  @Post()
  @Roles('SUPER_ADMIN')
  async save(@Req() request: { user?: AuthPrincipal }, @Body(new ZodBody(ReplyModelSchema)) body: z.infer<typeof ReplyModelSchema>) {
    return { data: await this.models.save(body, request.user?.sub ?? null) };
  }
}
