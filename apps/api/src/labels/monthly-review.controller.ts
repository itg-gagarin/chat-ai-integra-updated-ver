import { Controller, ForbiddenException, Get, HttpCode, Injectable, Param, Post, Req, UseGuards, BadRequestException, type PipeTransform } from '@nestjs/common';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { MANUAL_LABEL_ROLES, Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ServiceTokenOnlyGuard } from '../auth/service-token-only.guard';
import { AdminGuard } from '../rules/admin.guard';
import { MONTH_PATTERN } from './monthly-review.logic';
import { MonthlyReviewService } from './monthly-review.service';

@Injectable()
class MonthPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!MONTH_PATTERN.test(value)) throw new BadRequestException('The month must look like 2026-11');
    return value;
  }
}

/** The Monthly review tab of "Label corrections" (Phase 2, items 5 and 9). Super admin only, reads included. */
@Controller('api/v1/monthly-reviews')
@UseGuards(AdminGuard, RolesGuard)
@Roles(...MANUAL_LABEL_ROLES)
export class MonthlyReviewController {
  constructor(private readonly reviews: MonthlyReviewService) {}

  @Get()
  async list() {
    return { data: await this.reviews.list() };
  }

  @Get(':month')
  async detail(@Param('month', MonthPipe) month: string) {
    return { data: await this.reviews.detail(month) };
  }

  @Post(':month/reviewed')
  @HttpCode(200)
  async reviewed(@Param('month', MonthPipe) month: string, @Req() request: { user?: AuthPrincipal }) {
    const user = request.user;
    if (!user) throw new ForbiddenException('This action is for a signed-in user, not the service token');
    return { data: await this.reviews.markReviewed(month, { id: user.sub, email: user.email, name: user.name || user.email }) };
  }

  /** Asks the model to group the month's OTHERS again, when it failed the first time. */
  @Post(':month/group')
  @HttpCode(200)
  async group(@Param('month', MonthPipe) month: string) {
    return { data: await this.reviews.regroup(month) };
  }
}

/** The worker's side: asked a few times a day, it does something once a month. */
@Controller('api/v1/monthly-reviews/internal')
@UseGuards(AdminGuard, ServiceTokenOnlyGuard)
export class MonthlyReviewJobController {
  constructor(private readonly reviews: MonthlyReviewService) {}

  @Post('check')
  @HttpCode(200)
  check() {
    return this.reviews.check();
  }
}
