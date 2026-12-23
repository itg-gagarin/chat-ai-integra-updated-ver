import { Body, Controller, Get, ParseIntPipe, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { MESSAGE_FLAGS, OTHERS_REASONS, PRODUCT_CONFIDENCE_LEVELS } from '@integra/shared';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { RolesGuard } from '../auth/roles.guard';
import { UnscopedOnlyGuard } from '../auth/unscoped-only.guard';
import { RULE_POLICY_ACTIVATE_ROLES, RULE_POLICY_DRAFT_ROLES, Roles } from '../auth/roles.decorator';
import { AdminGuard } from './admin.guard';
import { EditablePolicySchema } from './rule-policy.editable';
import { CategorySchema } from './rule-policy.schema';
import { RulePolicyService } from './rule-policy.service';
import { ZodBody } from './zod-body.pipe';
import type { PolicyActor } from './rule-policy-store.service';

const NoteSchema = z.string().trim().max(500).optional();

const CreateDraftSchema = z.object({
  note: NoteSchema,
  /** Seed the draft from an earlier version instead of from whatever is currently live. */
  from_version: z.number().int().positive().optional(),
  /**
   * Seed from the committed rule/*.yaml files instead. This is how a rule change shipped in the
   * repository reaches a runtime that already has a published policy, which otherwise shadows
   * those files completely.
   */
  from_yaml: z.boolean().optional(),
});

const SaveDraftSchema = z.object({
  note: NoteSchema,
  policy: EditablePolicySchema,
  /** `updated_at` of the draft the form was filled from. A department may have changed it since. */
  updated_at: z.string().datetime({ offset: true }).optional(),
});

const SimulateSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  /** Present means "preview this category deterministically"; absent means "let the AI decide". */
  category: CategorySchema.optional(),
  language: z.enum(['id', 'en', 'zh']).optional(),
  has_cv: z.boolean().optional(),
  /** Preview mode only: see where a given product would land without asking the AI. */
  product_category: z.string().trim().min(2).max(64).nullable().optional(),
  product_confidence: z.enum(PRODUCT_CONFIDENCE_LEVELS).optional(),
  /**
   * Preview mode only. Which of the six OTHERS piles, which labels the message carries, and how
   * sure the classifier would be — the three things that decide whether the sender hears back.
   */
  others_reason: z.enum(OTHERS_REASONS).nullable().optional(),
  flags: z.array(z.enum(MESSAGE_FLAGS)).max(MESSAGE_FLAGS.length).optional(),
  confidence: z.enum(['high', 'medium', 'low']).optional(),
});

const ActivateSchema = z.object({ note: NoteSchema });

const LimitSchema = z.coerce.number().int().positive().max(200).default(50);
const VersionQuerySchema = z.coerce.number().int().positive().optional();

/**
 * The rule-policy editor's API.
 *
 * Registered ahead of RulesController in rules.module.ts so `/rules/policy/...` is matched here
 * rather than being swallowed by RulesController's `GET /rules/:id`.
 *
 * Two guards, in order and both required. AdminGuard answers "who is calling?"; RolesGuard
 * answers "may they do this?" and is the only thing that decides — the dashboard hides buttons
 * as a courtesy, not as a control, and a curl with a VIEWER token gets the same 403 the UI
 * implies. The machine principal (`x-service-token`) authenticates but never authorises here:
 * RolesGuard refuses a request that AdminGuard admitted without resolving a person.
 *
 * The third guard is about whose rules these are: the policy holds every department's, so an
 * account limited to departments neither reads nor drafts it (2026-12-23). Its own part is at
 * /api/v1/department-settings.
 */
@UseGuards(AdminGuard, RolesGuard, UnscopedOnlyGuard)
@Controller('api/v1/rules/policy')
export class RulePolicyController {
  constructor(private readonly policy: RulePolicyService) {}

  // --- read: every role that sees every department -------------------------------------------------------------

  /** Everything the editor screen needs in one call: active state, form values, locks, history. */
  @Get()
  overview() { return this.policy.overview(); }

  @Get('versions')
  async versions(@Query('limit') limit?: string) {
    return { data: await this.policy.listVersions(LimitSchema.parse(limit ?? undefined)) };
  }

  @Get('audit')
  async audit(@Query('limit') limit?: string, @Query('version') version?: string) {
    return { data: await this.policy.listAudit(LimitSchema.parse(limit ?? undefined), VersionQuerySchema.parse(version ?? undefined)) };
  }

  @Get('versions/:version')
  async version(@Param('version', ParseIntPipe) version: number) {
    return { data: await this.policy.getVersion(version) };
  }

  // --- draft: RULE_EDITOR and SUPER_ADMIN ----------------------------------------------------

  @Post('drafts')
  @Roles(...RULE_POLICY_DRAFT_ROLES)
  async createDraft(@Req() request: PrincipalRequest, @Body(new ZodBody(CreateDraftSchema)) body: z.infer<typeof CreateDraftSchema>) {
    return { data: await this.policy.createDraft(actorOf(request), body) };
  }

  @Post('versions/:version/save')
  @Roles(...RULE_POLICY_DRAFT_ROLES)
  async saveDraft(
    @Req() request: PrincipalRequest,
    @Param('version', ParseIntPipe) version: number,
    @Body(new ZodBody(SaveDraftSchema)) body: z.infer<typeof SaveDraftSchema>,
  ) {
    return { data: await this.policy.saveDraft(version, actorOf(request), body.policy, body.note, body.updated_at) };
  }

  @Post('versions/:version/validate')
  @Roles(...RULE_POLICY_DRAFT_ROLES)
  async validate(@Req() request: PrincipalRequest, @Param('version', ParseIntPipe) version: number) {
    return { data: await this.policy.validateDraft(version, actorOf(request)) };
  }

  @Post('versions/:version/simulate')
  @Roles(...RULE_POLICY_DRAFT_ROLES)
  async simulate(
    @Req() request: PrincipalRequest,
    @Param('version', ParseIntPipe) version: number,
    @Body(new ZodBody(SimulateSchema)) body: z.infer<typeof SimulateSchema>,
  ) {
    return { data: await this.policy.simulateDraft(version, actorOf(request), body) };
  }

  @Post('versions/:version/discard')
  @Roles(...RULE_POLICY_DRAFT_ROLES)
  async discard(@Req() request: PrincipalRequest, @Param('version', ParseIntPipe) version: number) {
    return { data: await this.policy.discardDraft(version, actorOf(request)) };
  }

  // --- activation: SUPER_ADMIN only --------------------------------------------------------

  @Post('versions/:version/publish')
  @Roles(...RULE_POLICY_ACTIVATE_ROLES)
  async publish(
    @Req() request: PrincipalRequest,
    @Param('version', ParseIntPipe) version: number,
    @Body(new ZodBody(ActivateSchema)) body: z.infer<typeof ActivateSchema>,
  ) {
    return { data: await this.policy.publish(version, actorOf(request), body.note) };
  }

  @Post('versions/:version/rollback')
  @Roles(...RULE_POLICY_ACTIVATE_ROLES)
  async rollback(
    @Req() request: PrincipalRequest,
    @Param('version', ParseIntPipe) version: number,
    @Body(new ZodBody(ActivateSchema)) body: z.infer<typeof ActivateSchema>,
  ) {
    return { data: await this.policy.rollback(version, actorOf(request), body.note) };
  }
}

export interface PrincipalRequest { user?: AuthPrincipal; }

/** RolesGuard has already refused anything without a person, so `user` is present here. */
export function actorOf(request: PrincipalRequest): PolicyActor {
  const principal = request.user!;
  return { id: principal.sub, email: principal.email, role: principal.role };
}
