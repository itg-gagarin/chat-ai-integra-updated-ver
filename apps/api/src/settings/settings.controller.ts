import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { CareerLinkService, MAX_CAREER_LINK_LENGTH } from './career-link.service';
import { DEFAULT_UNCLEAR_HOURS, MAX_WINDOW_HOURS } from './session-windows';
import { SessionWindowsService } from './session-windows.service';
import { StaffNumbersSchema, StaffNumbersService } from './staff-numbers.service';
import { TestingModeService } from './testing-mode.service';

/** An https address and nothing else: it is sent to every job applicant exactly as written. */
export const CareerLinkSchema = z.object({
  url: z.string().trim().max(MAX_CAREER_LINK_LENGTH)
    .regex(/^https:\/\/[^\s/]+\.[^\s]+$/, 'Gunakan alamat https:// yang lengkap, tanpa spasi'),
});

const hours = (min: number) => z.number().int('Use whole hours').min(min).max(MAX_WINDOW_HOURS);

/** The quiet window may be 0 (close at once) and so may the unclear one (off); the other two need time for somebody to act. */
export const SessionWindowsSchema = z.object({ quiet_hours: hours(0), relay_hours: hours(1), takeover_hours: hours(1), unclear_hours: hours(0).default(DEFAULT_UNCLEAR_HOURS) });

export const TestingModeSchema = z.object({
  enabled: z.boolean(),
  numbers: z.array(z.object({
    wa_number: z.string().trim().min(6).max(32),
    note: z.string().trim().max(120).default(''),
  })).max(50).default([]),
});

/**
 * `user` is the property AdminGuard assigns the verified principal to, and RolesGuard reads the
 * same one. An earlier version of this file called it `principal`, which type-checked — the field
 * was optional — and silently recorded every testing-mode change as having no author at all.
 */
interface PrincipalRequest { user?: AuthPrincipal }

/**
 * Operational settings. Reading is open to every admin role — "is testing mode on?" is something
 * anyone looking at a quiet inbox needs to be able to answer — while changing it is limited to
 * SUPER_ADMIN, because switching it on stops real customers' messages from being processed.
 */
@UseGuards(AdminGuard, RolesGuard)
@Controller('api/v1/settings')
export class SettingsController {
  constructor(
    private readonly testing: TestingModeService,
    private readonly staff: StaffNumbersService,
    private readonly careerLink: CareerLinkService,
    private readonly windows: SessionWindowsService,
  ) {}

  @Get('testing-mode')
  async testingMode() {
    return { data: await this.testing.get() };
  }

  // POST rather than PUT: every request in this API is a GET or a POST, so a proxy or gateway in
  // front of it never has to be configured to pass anything else through.
  @Post('testing-mode')
  @Roles('SUPER_ADMIN')
  async saveTestingMode(
    @Req() request: PrincipalRequest,
    @Body(new ZodBody(TestingModeSchema)) body: z.infer<typeof TestingModeSchema>,
  ) {
    return { data: await this.testing.save(body, request.user?.sub ?? null) };
  }

  @Get('staff-numbers')
  async staffNumbers() {
    return { data: await this.staff.get() };
  }

  @Post('staff-numbers')
  @Roles('SUPER_ADMIN')
  async saveStaffNumbers(@Req() request: PrincipalRequest, @Body(new ZodBody(StaffNumbersSchema)) body: z.infer<typeof StaffNumbersSchema>) {
    return { data: await this.staff.save(body, request.user?.sub ?? null) };
  }

  /** The link sent with every JOB reply. Read by any admin; changed by SUPER_ADMIN, like testing mode. */
  @Get('career-link')
  async getCareerLink() {
    return { data: await this.careerLink.get() };
  }

  @Post('career-link')
  @Roles('SUPER_ADMIN')
  async saveCareerLink(
    @Req() request: PrincipalRequest,
    @Body(new ZodBody(CareerLinkSchema)) body: z.infer<typeof CareerLinkSchema>,
  ) {
    return { data: await this.careerLink.save(body.url, request.user?.sub ?? null) };
  }

  /** How long conversations stay open. Read by any admin; changed by SUPER_ADMIN, effective at once. */
  @Get('session-windows')
  async getSessionWindows() {
    return { data: await this.windows.get() };
  }

  @Post('session-windows')
  @Roles('SUPER_ADMIN')
  async saveSessionWindows(
    @Req() request: PrincipalRequest,
    @Body(new ZodBody(SessionWindowsSchema)) body: z.infer<typeof SessionWindowsSchema>,
  ) {
    return { data: await this.windows.save(body, request.user?.sub ?? null) };
  }
}
