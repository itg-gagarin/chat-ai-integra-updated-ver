import { Body, Controller, Get, Ip, Post, Req, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service';
import { JwtAuthGuard, type AuthenticatedRequest } from './jwt-auth.guard';

@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** The client address feeds the failed-attempt limit (LoginThrottle). */
  @Post('login') login(@Body() body: unknown, @Ip() address: string) { return this.auth.login(body, address); }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@Req() request: AuthenticatedRequest) { return this.auth.getActiveUser(request.user!.sub, request.user!.iat); }
}
