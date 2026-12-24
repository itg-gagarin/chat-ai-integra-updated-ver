import { Module } from '@nestjs/common';
import { AdminGuard } from '../rules/admin.guard';
import { EmailChannelService } from './email-channel.service';
import { CareerLinkService } from './career-link.service';
import { SettingsController } from './settings.controller';
import { SessionWindowsService } from './session-windows.service';
import { StaffNumbersService } from './staff-numbers.service';
import { TestingModeService } from './testing-mode.service';

/**
 * Exported because the channel layer asks TestingModeService, on every inbound message, whether
 * this sender may be processed at all, and every JOB reply reads its link from CareerLinkService.
 * It imports nothing, so any module may import it without a cycle.
 */
@Module({
  controllers: [SettingsController],
  providers: [TestingModeService, StaffNumbersService, CareerLinkService, SessionWindowsService, EmailChannelService, AdminGuard],
  exports: [TestingModeService, CareerLinkService, SessionWindowsService, EmailChannelService],
})
export class SettingsModule {}
