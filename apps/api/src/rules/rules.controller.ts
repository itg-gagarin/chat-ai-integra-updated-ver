import { Body, Controller, Get, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import { RuleContextSchema } from '@integra/shared';
import { DatabaseService } from '../database/database.service';
import { RolesGuard } from '../auth/roles.guard';
import { RULE_POLICY_ACTIVATE_ROLES, Roles } from '../auth/roles.decorator';
import { UnscopedOnlyGuard } from '../auth/unscoped-only.guard';
import { AdminGuard } from './admin.guard';
import { RuleEngineService } from './rule-engine.service';
import { RuleRegistryService } from './rule-registry.service';
import { RulePolicyService } from './rule-policy.service';
import { actorOf, type PrincipalRequest } from './rule-policy.controller';

/** Every department's rules, so not for an account limited to some of them. */
@UseGuards(AdminGuard, RolesGuard, UnscopedOnlyGuard)
@Controller('api/v1/rules')
export class RulesController {
  constructor(
    private readonly registry: RuleRegistryService,
    private readonly engine: RuleEngineService,
    private readonly database: DatabaseService,
    private readonly policy: RulePolicyService,
  ) {}

  /** Now also reports where the running policy came from — rule/*.yaml or a published version. */
  @Get() list() { return { data: this.registry.list(), active_policy: this.registry.activePolicy() }; }
  @Get('sources') sources() { return { data: this.registry.listSources(), active_policy: this.registry.activePolicy() }; }

  @Get(':id/versions')
  async versions(@Param('id') id: string) {
    const result = await this.database.query(`SELECT logical_id, version, source_hash, status, created_at, archived_at FROM compiled_rules WHERE logical_id=$1 ORDER BY created_at DESC`, [id]);
    return { data: result.rows };
  }

  @Get(':id') get(@Param('id') id: string) {
    const rule = this.registry.find(id);
    if (!rule) throw new NotFoundException(`Rule ${id} not found`);
    return { data: rule };
  }

  @Post('simulate')
  simulate(@Body() body: { phase?: string; context: unknown }) {
    return { data: this.engine.execute(body.phase ?? 'POST_CLASSIFICATION', RuleContextSchema.parse(body.context)) };
  }

  @Post('validate-source') validate() { return this.registry.validate(); }

  /**
   * Re-reads rule/*.yaml into the running process. Restricted to SUPER_ADMIN: it is one of the
   * three actions that change what customers actually receive, so it sits with publish and
   * rollback rather than with the read-only endpoints it used to share a guard with.
   *
   * It does not un-publish anything — a published database policy still wins afterwards.
   */
  @Post('reload')
  @Roles(...RULE_POLICY_ACTIVATE_ROLES)
  reload(@Req() request: PrincipalRequest) { return this.policy.reloadFromYaml(actorOf(request)); }
}
