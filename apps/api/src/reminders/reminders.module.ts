import { Body, Controller, Get, HttpCode, Module, Post, Req, UseGuards } from '@nestjs/common';
import type { z } from 'zod';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { scopeOf } from '../auth/departments';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ServiceTokenOnlyGuard } from '../auth/service-token-only.guard';
import { MailModule } from '../mail/mail.module';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { EnquiryRemindersService, ReminderSettingsSchema } from './enquiry-reminders.service';

@UseGuards(AdminGuard, RolesGuard)
@Controller('api/v1/reminders')
export class RemindersController {
  constructor(private readonly reminders: EnquiryRemindersService) {}

  /** Open enquiries by age, within the caller's departments. */
  @Get('open-enquiries')
  async open(@Req() request: { user?: AuthPrincipal }) {
    return { data: await this.reminders.open(scopeOf(request.user)) };
  }

  @Get('settings')
  async settings() {
    return { data: await this.reminders.settings() };
  }

  @Post('settings')
  @Roles('SUPER_ADMIN')
  async save(@Req() request: { user?: AuthPrincipal }, @Body(new ZodBody(ReminderSettingsSchema)) body: z.infer<typeof ReminderSettingsSchema>) {
    return { data: await this.reminders.save(body, request.user?.sub ?? null) };
  }

  @Post('internal/run')
  @HttpCode(200)
  @UseGuards(ServiceTokenOnlyGuard)
  run() {
    return this.reminders.run();
  }
}

@Module({ imports: [MailModule], controllers: [RemindersController], providers: [EnquiryRemindersService, AdminGuard] })
export class RemindersModule {}
