import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import type { z } from 'zod';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { AlertRecipientsSchema, AlertRecipientsService } from './alert-recipients.service';

interface PrincipalRequest { user?: AuthPrincipal }

/**
 * Settings → Email sender → who is emailed about alarms. Any admin may see the list and whether
 * ALERTS_ENABLED is on; changing it is SUPER_ADMIN's, like the forward copies.
 */
@UseGuards(AdminGuard, RolesGuard)
@Controller('api/v1/settings/alert-recipients')
export class AlertRecipientsController {
  constructor(private readonly recipients: AlertRecipientsService) {}

  @Get()
  async get() {
    return { data: await this.recipients.get() };
  }

  @Post()
  @Roles('SUPER_ADMIN')
  async save(
    @Req() request: PrincipalRequest,
    @Body(new ZodBody(AlertRecipientsSchema)) body: z.infer<typeof AlertRecipientsSchema>,
  ) {
    return { data: await this.recipients.save(body, request.user?.sub ?? null) };
  }
}
