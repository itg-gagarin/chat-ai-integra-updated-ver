import { Body, ConflictException, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { RULE_POLICY_DRAFT_ROLES, Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ServiceTokenOnlyGuard } from '../auth/service-token-only.guard';
import { DatabaseService } from '../database/database.service';
import { GmailConnectionService } from '../mail/gmail-connection.service';
import { GmailInboxConnection } from '../mail/gmail-inbox';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { EmailChannelService } from '../settings/email-channel.service';
import { EMAIL_LEVELS, EMAIL_MODES, normalizeDomain } from './email-policy';
import { EmailPreviewService } from './email-preview.service';
import { DEFAULT_EMAIL_RULES, EmailRulesSchema } from './email-rules';
import { EmailSyncService } from './email-sync.service';
import { inDomains } from './mail-verdict';
import { isPublicDomain } from './staff-domains';

const Domain = z.string().trim().max(253).transform((value, context) => {
  const domain = normalizeDomain(value);
  if (domain && !isPublicDomain(domain)) return domain;
  context.addIssue({ code: 'custom', message: domain ? `${domain} is a public mail provider: customers use it too` : `"${value}" is not a domain` });
  return z.NEVER;
});

export const EmailChannelSchema = z.object({
  mode: z.enum(EMAIL_MODES),
  /** Null follows the connected accounts. */
  staff_domains: z.array(Domain).max(30).nullable().transform((list) => list && [...new Set(list)]),
  categories: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/), z.enum(EMAIL_LEVELS)),
});

/** Null goes back to the shipped rules. */
const SaveRulesSchema = z.object({ rules: EmailRulesSchema.nullable() });
const PreviewSchema = z.object({
  from_name: z.string().max(100).default(''), subject: z.string().max(300).default(''), text: z.string().trim().min(1).max(8000),
});

interface PrincipalRequest { user?: AuthPrincipal }
const IGNORED_SHOWN = 50;

/**
 * Settings → Email channel. Any admin may see what the channel does; connecting the mailbox,
 * switching sending on and reading the list of ignored mail are SUPER_ADMIN's. Guards sit on each
 * handler because the last one is the worker's.
 */
@Controller('api/v1/settings/email-channel')
export class EmailChannelController {
  constructor(
    private readonly channel: EmailChannelService,
    private readonly inbox: GmailInboxConnection,
    private readonly sender: GmailConnectionService,
    private readonly sync: EmailSyncService,
    private readonly database: DatabaseService,
    private readonly preview: EmailPreviewService,
  ) {}

  @Get()
  @UseGuards(AdminGuard, RolesGuard)
  async get() {
    const setting = await this.channel.get();
    const [mailbox, reading, sender, used, suggested] = await Promise.all([
      this.inbox.status(), this.sync.status(), this.sender.senderEmail(), this.sync.staffDomains(setting), this.sync.staffDomains({ staff_domains: null }),
    ]);
    return { data: {
      ...setting, staff_domains_used: used,
      // Colleagues write from these too: their mail would be read, and answered, as a customer's.
      staff_domains_missing: suggested.filter((domain) => !inDomains(`x@${domain}`, used)),
      mailbox, reading, shared_with_sender: Boolean(mailbox.email) && mailbox.email === sender,
    } };
  }

  @Post()
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles('SUPER_ADMIN')
  async save(@Req() request: PrincipalRequest, @Body(new ZodBody(EmailChannelSchema)) body: z.infer<typeof EmailChannelSchema>) {
    if (body.mode !== 'off') {
      if (!await this.inbox.senderEmail()) throw new ConflictException('Connect the customer mailbox first');
      // Without one, a colleague's mail would be read, and answered, as a customer's.
      if (!(await this.sync.staffDomains(body)).length) throw new ConflictException('Add at least one staff domain first');
    }
    await this.channel.save(body, request.user?.sub ?? null);
    return this.get();
  }

  @Post('connect')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles('SUPER_ADMIN')
  connect(@Req() request: PrincipalRequest) {
    return { data: { url: this.inbox.authorizationUrl(request.user?.sub ?? null) } };
  }

  @Post('disconnect')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles('SUPER_ADMIN')
  async disconnect(@Req() request: PrincipalRequest) {
    // Off as well, so connecting an account again never starts sending by itself.
    await this.channel.save({ ...await this.channel.get(), mode: 'off' }, request.user?.sub ?? null);
    await this.inbox.disconnect();
    return this.get();
  }

  /** What email asks, how often it answers and who is copied in, beside the shipped rules. */
  @Get('rules')
  @UseGuards(AdminGuard, RolesGuard)
  async rules() {
    return { data: { ...await this.channel.rules(), defaults: DEFAULT_EMAIL_RULES } };
  }

  @Post('rules')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles(...RULE_POLICY_DRAFT_ROLES)
  async saveRules(@Req() request: PrincipalRequest, @Body(new ZodBody(SaveRulesSchema)) body: z.infer<typeof SaveRulesSchema>) {
    await this.channel.saveRules(body.rules, request.user?.sub ?? null);
    return this.rules();
  }

  /** What would happen to a mail under the saved rules. Nothing is stored or sent. */
  @Post('preview')
  @HttpCode(200)
  @UseGuards(AdminGuard, RolesGuard)
  @Roles(...RULE_POLICY_DRAFT_ROLES)
  async tryIt(@Body(new ZodBody(PreviewSchema)) body: z.infer<typeof PreviewSchema>) {
    return { data: await this.preview.run(body) };
  }

  /** The newest mail left alone and why, to check the filters against. It names senders and subjects. */
  @Get('ignored')
  @UseGuards(AdminGuard, RolesGuard)
  @Roles('SUPER_ADMIN')
  async ignored() {
    const rows = (await this.database.query<{ id: string; reason: string; occurred_at: Date | string; sender: string | null; subject: string | null }>(
      `SELECT id, status AS reason, occurred_at, payload->>'sender' AS sender, payload->>'subject' AS subject
       FROM channel_webhook_events WHERE channel = 'email' AND event_type = 'message.ignored'
       ORDER BY occurred_at DESC LIMIT $1`,
      [IGNORED_SHOWN],
    )).rows;
    return { data: rows };
  }

  /** The worker's clock. */
  @Post('internal/sync')
  @HttpCode(200)
  @UseGuards(ServiceTokenOnlyGuard)
  run() { return this.sync.sync(); }
}
