import { Injectable } from '@nestjs/common';
import { RuleContextSchema, type CompiledRule, type RuleExecutionResult } from '@integra/shared';
import { RuleRegistryService } from './rule-registry.service';
import { RuleEvaluatorService } from './rule-evaluator.service';
import { RuleActionExecutorService } from './rule-action-executor.service';

const scopeRank: Record<string, number> = { GLOBAL: 0, CHANNEL: 1, DEPARTMENT: 2, CHATBOT: 3, SCENARIO: 4 };

@Injectable()
export class RuleEngineService {
  constructor(
    private readonly registry: RuleRegistryService,
    private readonly evaluator: RuleEvaluatorService,
    private readonly executor: RuleActionExecutorService,
  ) {}

  execute(phase: string, input: unknown): RuleExecutionResult {
    const started = performance.now();
    const context = RuleContextSchema.parse(input) as Record<string, unknown>;
    const candidates = this.registry.forPhase(phase).filter((rule) => this.inScope(rule, context))
      .sort((a, b) => ((scopeRank[b.scope.type] ?? 0) - (scopeRank[a.scope.type] ?? 0)) || (b.priority - a.priority));
    const matched: CompiledRule[] = [];
    for (const rule of candidates) {
      const isMatch = rule.conditions.every((condition) => this.evaluator.evaluate(condition, context));
      if (isMatch) {
        matched.push(rule);
        if (rule.stop_on_match) break;
      }
    }
    const executed = this.executor.execute(matched);
    return {
      phase, evaluated_rule_ids: candidates.map((rule) => rule.id), matched_rule_ids: matched.map((rule) => rule.id),
      actions: executed.actions, resolution: executed.resolution as Record<string, unknown>, execution_ms: Math.round(performance.now() - started),
    };
  }

  private inScope(rule: CompiledRule, context: Record<string, unknown>): boolean {
    if (rule.scope.type === 'GLOBAL') return true;
    const expected = rule.scope.value;
    if (rule.scope.type === 'CHANNEL') return context.channel === expected;
    if (rule.scope.type === 'DEPARTMENT') return context.department === expected;
    if (rule.scope.type === 'CHATBOT') return context.chatbot_id === expected;
    return context.scenario === expected;
  }
}
