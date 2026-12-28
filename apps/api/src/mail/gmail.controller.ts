import { Body, Controller, Get, HttpCode, Logger, Post, Query, Redirect, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { sourceOf, type SourceRequest } from '../auth/auth.service';
import { GoogleLoginService } from '../auth/google-login.service';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { GmailConnectionService } from './gmail-connection.service';
import { GmailInboxConnection } from './gmail-inbox';
import { MailerService } from './mailer.service';

export const TestMailSchema = z.object({ to: z.string().trim().max(254).email('Alamat email belum benar') });

interface PrincipalRequest { user?: AuthPrincipal }

/**
 * Settings → the Gmail account PIC forwards are sent from. Anyone signed in may see which account
 * it is; connecting, disconnecting and sending a test are SUPER_ADMIN's, like the other settings
 * that decide whether a customer's message reaches anybody at all.
 *
 * Guards sit on each handler rather than on the class, because Google's redirect back to
 * `callback` arrives as a plain browser navigation with no bearer token. That handler is
 * protected by the signed `state` it was sent out with instead.
 */
@Controller('api/v1/settings/gmail')
export class GmailController {
  private readonly logger = new Logger(GmailController.name);

  constructor(
    private readonly gmail: GmailConnectionService,
    private readonly mailer: MailerService,
    private readonly inbox: GmailInboxConnection,
    private readonly login: GoogleLoginService,
  ) {}

  @Get()
  @UseGuards(AdminGuard, RolesGuard)
  async status() {
    return { data: await this.gmail.status() };
  }

  /** The browser cannot carry the bearer token through a redirect, so it asks for the URL and goes there itself. */
  @Post('connect')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles('SUPER_ADMIN')
  connect(@Req() request: PrincipalRequest) {
    return { data: { url: this.gmail.authorizationUrl(request.user?.sub ?? null) } };
  }

  /** One redirect URI for both accounts and for signing in: the signed state says what the consent was for. */
  @Get('callback')
  @Redirect()
  async callback(@Req() request: SourceRequest, @Query('code') code?: string, @Query('state') state?: string, @Query('error') error?: string) {
    if (this.login.owns(state)) {
      const outcome = await this.login.complete({ code, state, error }, sourceOf(request));
      // After the '#', which a browser never sends to a server, so it reaches no access log.
      return { url: `${this.frontend()}/login#${new URLSearchParams({ google: 'ticket' in outcome ? outcome.ticket : '', ...('error' in outcome ? { error: outcome.error, ...(outcome.email ? { email: outcome.email } : {}) } : {}) })}` };
    }
    const forInbox = this.inbox.owns(state);
    const back = (params: Record<string, string>) => ({
      url: `${this.settingsUrl()}?${new URLSearchParams({ ...params, ...(forInbox ? { tab: 'inbox', account: 'inbox' } : {}) })}`,
    });
    // "access_denied" is the admin pressing Cancel on Google's screen: not a fault, just nothing done.
    if (error) return back({ gmail: 'error', message: error === 'access_denied' ? 'Persetujuan dibatalkan di Google.' : `Google: ${error}` });
    if (!code || !state) return back({ gmail: 'error', message: 'Jawaban Google tidak lengkap. Mulai lagi.' });
    try {
      return back({ gmail: 'connected', email: await (forInbox ? this.inbox : this.gmail).complete(code, state) });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      this.logger.warn(`Gmail connect failed: ${message}`);
      return back({ gmail: 'error', message: message.slice(0, 300) });
    }
  }

  @Post('disconnect')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles('SUPER_ADMIN')
  async disconnect() {
    await this.gmail.disconnect();
    return { data: await this.gmail.status() };
  }

  /**
   * One short email to an address the admin types, to prove the account can send before a PIC
   * depends on it. Only to that address: the forward CC/BCC copies are for forwards, not tests.
   */
  @Post('test')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles('SUPER_ADMIN')
  async test(@Body(new ZodBody(TestMailSchema)) body: z.infer<typeof TestMailSchema>) {
    const sent = await this.mailer.send({
      to: body.to,
      subject: 'Uji coba email pengirim forward PIC',
      text: 'Email uji dari Integra AI Assistant. Pesan WhatsApp pelanggan akan diteruskan ke PIC dari alamat ini.',
      html: '<p style="font-family:Arial,Helvetica,sans-serif;font-size:14px">Email uji dari <b>Integra AI Assistant</b>. Pesan WhatsApp pelanggan akan diteruskan ke PIC dari alamat ini.</p>',
      message_id: `<test-${Date.now()}@${await this.mailer.messageIdDomain()}>`,
    });
    return { data: { to: body.to, message_id: sent.message_id } };
  }

  private frontend(): string {
    return (process.env.FRONTEND_URL?.trim() || 'http://localhost:5173').replace(/\/+$/, '');
  }

  private settingsUrl(): string {
    return `${this.frontend()}/settings`;
  }
}
