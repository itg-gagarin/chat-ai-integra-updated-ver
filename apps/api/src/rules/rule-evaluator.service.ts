import { Injectable } from '@nestjs/common';
import type { RuleCondition } from '@integra/shared';

@Injectable()
export class RuleEvaluatorService {
  evaluate(condition: RuleCondition, context: Record<string, unknown>): boolean {
    if (condition.conditions && condition.logical_operator) {
      return condition.logical_operator === 'AND'
        ? condition.conditions.every((child) => this.evaluate(child, context))
        : condition.conditions.some((child) => this.evaluate(child, context));
    }
    const actual = this.getPath(context, condition.field!);
    switch (condition.operator) {
      case 'equals': return this.equal(actual, condition.value);
      case 'not_equals': return !this.equal(actual, condition.value);
      case 'contains': return Array.isArray(actual) ? actual.some((item) => this.equal(item, condition.value)) : typeof actual === 'string' && actual.includes(String(condition.value));
      case 'not_contains': return !(Array.isArray(actual) ? actual.some((item) => this.equal(item, condition.value)) : typeof actual === 'string' && actual.includes(String(condition.value)));
      case 'in': return Array.isArray(condition.value) && condition.value.some((item) => this.equal(actual, item));
      case 'not_in': return Array.isArray(condition.value) && !condition.value.some((item) => this.equal(actual, item));
      case 'greater_than': return this.comparable(actual, condition.value, (a, b) => a > b);
      case 'greater_than_or_equal': return this.comparable(actual, condition.value, (a, b) => a >= b);
      case 'less_than': return this.comparable(actual, condition.value, (a, b) => a < b);
      case 'less_than_or_equal': return this.comparable(actual, condition.value, (a, b) => a <= b);
      case 'exists': return actual !== undefined && actual !== null;
      case 'not_exists': return actual === undefined || actual === null;
      case 'is_true': return actual === true;
      case 'is_false': return actual === false;
      default: return false;
    }
  }

  getPath(context: Record<string, unknown>, path: string): unknown {
    return path.split('.').reduce<unknown>((value, key) => value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, context);
  }

  private equal(left: unknown, right: unknown): boolean { return Object.is(left, right); }
  private comparable(left: unknown, right: unknown, comparison: (a: number, b: number) => boolean): boolean {
    return typeof left === 'number' && typeof right === 'number' && comparison(left, right);
  }
}
