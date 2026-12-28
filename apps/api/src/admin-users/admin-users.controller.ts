import { Body, Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import {
  AdminUsersService,
  CreateAdminUserSchema,
  PicLoginSchema,
  ResetPasswordSchema,
  UpdateAdminUserSchema,
  type CreateAdminUser,
  type PicLogin,
  type UpdateAdminUser,
} from './admin-users.service';

/** RolesGuard has already refused the service token, so `user` is always a signed-in person. */
interface SuperAdminRequest { user: AuthPrincipal }

/**
 * Admin accounts (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 5): super admins only, for every
 * endpoint including the list, because the list shows who can see which department's customers.
 * GET and POST only, like the rest of this API.
 */
@UseGuards(AdminGuard, RolesGuard)
@Roles('SUPER_ADMIN')
@Controller('api/v1/admin-users')
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  @Get()
  async list() { return { data: await this.users.list() }; }

  @Get('sign-ins')
  async signIns() { return { data: await this.users.signIns() }; }

  @Post()
  async create(@Body(new ZodBody(CreateAdminUserSchema)) body: CreateAdminUser, @Req() request: SuperAdminRequest) {
    return { data: await this.users.create(body, request.user) };
  }

  /** Before `:id/…`: a login for a PIC, new or the account that already has their email. */
  @Post('from-pic')
  async fromPic(@Body(new ZodBody(PicLoginSchema)) body: PicLogin, @Req() request: SuperAdminRequest) {
    return { data: await this.users.linkPic(body, request.user) };
  }

  @Post(':id/update')
  async update(@Param('id') id: string, @Body(new ZodBody(UpdateAdminUserSchema)) body: UpdateAdminUser, @Req() request: SuperAdminRequest) {
    return { data: await this.users.update(id, body, request.user) };
  }

  @Post(':id/disable')
  async disable(@Param('id') id: string, @Req() request: SuperAdminRequest) {
    return { data: await this.users.disable(id, request.user) };
  }

  @Post(':id/delete')
  async remove(@Param('id') id: string, @Req() request: SuperAdminRequest) {
    return { data: await this.users.remove(id, request.user) };
  }

  @Post(':id/enable')
  async enable(@Param('id') id: string, @Req() request: SuperAdminRequest) {
    return { data: await this.users.enable(id, request.user) };
  }

  @Post(':id/reset-password')
  async resetPassword(@Param('id') id: string, @Body(new ZodBody(ResetPasswordSchema)) body: { password: string }, @Req() request: SuperAdminRequest) {
    return { data: await this.users.resetPassword(id, body.password, request.user) };
  }
}
