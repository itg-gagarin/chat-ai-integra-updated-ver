import { describe, expect, it } from 'vitest';
import { RuleEvaluatorService } from './rule-evaluator.service';

describe('RuleEvaluatorService', () => {
  const service = new RuleEvaluatorService();
  const context = { confidence: 'high', signals: ['legal_threat'], conversation: { status: 'HUMAN_ACTIVE' }, amount: 10, enabled: true };
  it.each([
    ['equals', 'confidence', 'high', true], ['not_equals', 'confidence', 'low', true],
    ['contains', 'signals', 'legal_threat', true], ['not_contains', 'signals', 'spam', true],
    ['in', 'confidence', ['high', 'medium'], true], ['not_in', 'confidence', ['low'], true],
    ['greater_than', 'amount', 5, true], ['greater_than_or_equal', 'amount', 10, true],
    ['less_than', 'amount', 20, true], ['less_than_or_equal', 'amount', 10, true],
    ['exists', 'confidence', undefined, true], ['not_exists', 'missing', undefined, true],
    ['is_true', 'enabled', undefined, true], ['is_false', 'enabled', undefined, false],
  ])('%s', (operator, field, value, expected) => expect(service.evaluate({ field, operator: operator as never, value }, context)).toBe(expected));
  it('supports nested fields', () => expect(service.evaluate({ field: 'conversation.status', operator: 'equals', value: 'HUMAN_ACTIVE' }, context)).toBe(true));
  it('supports AND/OR groups', () => expect(service.evaluate({ logical_operator: 'AND', conditions: [
    { field: 'confidence', operator: 'equals', value: 'high' },
    { logical_operator: 'OR', conditions: [{ field: 'amount', operator: 'less_than', value: 2 }, { field: 'enabled', operator: 'is_true' }] },
  ] }, context)).toBe(true));
});
