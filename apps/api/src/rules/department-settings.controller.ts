import { Body, Controller, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { assertDepartment } from '../auth/departments';
import { DEPARTMENT_SETTINGS_ROLES, Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from './admin.guard';
import { EditablePolicySchema } from './rule-policy.editable';
import { actorOf, type PrincipalRequest } from './rule-policy.controller';
import { RulePolicyService } from './rule-policy.service';
import { ZodBody } from './zod-body.pipe';

const SaveSchema = z.object({ revision: z.string().min(1).max(200), policy: EditablePolicySchema });

/** One department's own settings: how its messages are recognised, answered and asked about. */
@UseGuards(AdminGuard, RolesGuard)
@Roles(...DEPARTMENT_SETTINGS_ROLES)
@Controller('api/v1/department-settings')
export class DepartmentSettingsController {
  constructor(private readonly policy: RulePolicyService) {}

  @Get(':code')
  get(@Req() request: PrincipalRequest, @Param('code') code: string) {
    assertDepartment(request.user, code);
    return { data: this.policy.departmentSettings(code) };
  }

  /** Live at once, as a new version. Whatever the body says about another department is not read. */
  @Post(':code')
  @HttpCode(200)
  async save(@Req() request: PrincipalRequest, @Param('code') code: string, @Body(new ZodBody(SaveSchema)) body: z.infer<typeof SaveSchema>) {
    assertDepartment(request.user, code);
    return { data: await this.policy.saveDepartmentSettings(code, actorOf(request), body.policy, body.revision) };
  }
}
