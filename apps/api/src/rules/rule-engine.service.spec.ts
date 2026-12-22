import { describe, expect, it } from 'vitest';
import type { CompiledRule } from '@integra/shared';
import { RuleActionExecutorService } from './rule-action-executor.service';
import { RuleEngineService } from './rule-engine.service';
import { RuleEvaluatorService } from './rule-evaluator.service';

const rule = (id: string, priority: number, field: string, operator: 'equals' | 'contains', value: unknown, action: 'HUMAN_HANDOFF' | 'HUMAN_TRIAGE', reason: string): CompiledRule => ({
  id, name: id, type: 'HANDOFF', scope: { type: 'GLOBAL' }, phase: 'POST_CLASSIFICATION', priority, stop_on_match: true, enabled: true, version: '1.0',
  conditions: [{ field, operator, value }], actions: [{ type: action, payload: { reason } }], source_file: 'fixture.yaml', source_hash: 'a'.repeat(64), loaded_at: new Date(0).toISOString(), rule_set: 'fixture',
});

describe('RuleEngineService precedence', () => {
  const rules = [rule('repeated-complaint', 900, 'signals', 'contains', 'repeated_complaint', 'HUMAN_HANDOFF', 'repeated_complaint'), rule('monetary-claim', 850, 'signals', 'contains', 'monetary_claim', 'HUMAN_HANDOFF', 'monetary_claim'), rule('low-confidence', 750, 'confidence', 'equals', 'low', 'HUMAN_TRIAGE', 'low_confidence')];
  const registry = { forPhase: () => rules };
  const engine = new RuleEngineService(registry as never, new RuleEvaluatorService(), new RuleActionExecutorService());
  it('repeated complaint wins over monetary claim', () => {
    const result = engine.execute('POST_CLASSIFICATION', { signals: ['repeated_complaint', 'monetary_claim'], confidence: 'high' });
    expect(result.matched_rule_ids).toEqual(['repeated-complaint']);
    expect((result.resolution.handoff as { reason: string }).reason).toBe('repeated_complaint');
  });
  it('low confidence goes to human triage', () => expect((engine.execute('POST_CLASSIFICATION', { signals: [], confidence: 'low' }).resolution.handoff as { type: string }).type).toBe('HUMAN_TRIAGE'));
});
