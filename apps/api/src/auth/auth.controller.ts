import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ZodBody } from '../rules/zod-body.pipe';
import { AuthService, ChangePasswordSchema, sourceOf, type SourceRequest } from './auth.service';
import { googleClient } from './google-client';
import { GoogleLoginService } from './google-login.service';
import { JwtAuthGuard, type AuthenticatedRequest } from './jwt-auth.guard';

const Nonce = z.string().regex(/^[\w-]{16,64}$/);
const StartSchema = z.object({ nonce: Nonce });
const FinishSchema = z.object({ nonce: Nonce, ticket: z.string().max(1000) });

@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly google: GoogleLoginService) {}

  /** The client address feeds the failed-attempt limit (LoginThrottle). */
  @Post('login') login(@Body() body: unknown, @Req() request: SourceRequest) { return this.auth.login(body, request.ip, sourceOf(request)); }

  /** What the login page offers. Open: it is asked before anyone is signed in. */
  @Get('options') options() { return { data: { google: Boolean(googleClient()) } }; }

  @Post('google/start')
  @HttpCode(200)
  startGoogle(@Body(new ZodBody(StartSchema)) body: z.infer<typeof StartSchema>) { return { data: { url: this.google.authorizationUrl(body.nonce) } }; }

  @Post('google/finish')
  @HttpCode(200)
  finishGoogle(@Body(new ZodBody(FinishSchema)) body: z.infer<typeof FinishSchema>, @Req() request: SourceRequest) {
    return this.google.finish(body.ticket, body.nonce, sourceOf(request));
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@Req() request: AuthenticatedRequest) { return this.auth.getActiveUser(request.user!.sub, request.user!.iat, request.user!.amr); }

  /** Not behind AdminGuard, which refuses an account that still has to choose its own password. */
  @Post('password')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  changePassword(@Body(new ZodBody(ChangePasswordSchema)) body: z.infer<typeof ChangePasswordSchema>, @Req() request: AuthenticatedRequest) {
    return this.auth.changePassword(request.user!, body);
  }
}
