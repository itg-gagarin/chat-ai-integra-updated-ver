import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import type { z } from 'zod';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { ForwardRecipientsSchema, ForwardRecipientsService } from './forward-recipients.service';

interface PrincipalRequest { user?: AuthPrincipal }

/**
 * Settings → Email sender → who gets a copy of every forward to a PIC. Any admin may see the
 * lists; changing them is SUPER_ADMIN's, like the Gmail account itself, because every address
 * here receives every customer message that is forwarded.
 */
@UseGuards(AdminGuard, RolesGuard)
@Controller('api/v1/settings/forward-recipients')
export class ForwardRecipientsController {
  constructor(private readonly recipients: ForwardRecipientsService) {}

  @Get()
  async get() {
    return { data: await this.recipients.get() };
  }

  @Post()
  @Roles('SUPER_ADMIN')
  async save(
    @Req() request: PrincipalRequest,
    @Body(new ZodBody(ForwardRecipientsSchema)) body: z.infer<typeof ForwardRecipientsSchema>,
  ) {
    return { data: await this.recipients.save(body, request.user?.sub ?? null) };
  }
}
