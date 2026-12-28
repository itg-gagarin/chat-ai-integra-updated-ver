import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { OperationsOverviewService } from './operations-overview.service';
import { ReportingController } from './reporting.controller';
import { ReportingService } from './reporting.service';

/**
 * Tahap 3 of docs/DEPARTMENT-SCOPING-PLAN.md: the reports of an account limited to departments
 * cover only those departments, and the model cost is for accounts without a limit.
 */

const SALES_ONLY = { all: false, categories: ['SALES'] } as const;
const person = (departments: string[], role: AuthPrincipal['role'] = 'ANALYST') => ({
  user: { sub: 'u', email: 'u@x.test', name: 'U', role, departments } as unknown as AuthPrincipal,
});

describe('summary', () => {
  it('limits every figure to the departments and leaves OTHERS out', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes('GROUP BY category') ? [{ category: 'SALES', conversations: 4, messages: 9, auto_replied: 4, forwarded: 3, needs_manual_review: 1 }] : [{ conversations: 4 }],
    }));
    const summary = await new ReportingService({ query } as never).summary(7, SALES_ONLY);

    // Totals and categories only: the OTHERS breakdown is not even read.
    const calls = (query.mock.calls as unknown as Array<[string, unknown[]?]>).filter(([sql]) => !sql.includes('WHERE resolvable'));
    expect(calls).toHaveLength(4);
    for (const [sql, params] of calls) {
      expect(sql).toContain('WHERE (counted.category = ANY($2::text[])');
      expect(params).toEqual([7, ['SALES']]);
    }
    expect(summary.departments).toEqual(['SALES']);
    expect(summary.categories.map((entry) => entry.category)).toEqual(['SALES']);
    expect(summary.others_reasons).toEqual([]);
  });

  it('is unchanged for a caller without a limit', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const summary = await new ReportingService({ query } as never).summary(7, { all: true });
    const calls = (query.mock.calls as unknown as Array<[string, unknown[]?]>).filter(([sql]) => !sql.includes('WHERE resolvable'));
    expect(calls).toHaveLength(5);
    for (const [sql, params] of calls) {
      expect(sql).not.toContain('$2');
      expect(params).toEqual([7]);
    }
    expect(summary.departments).toBeNull();
    expect(summary.categories).toHaveLength(6);
  });
});

describe('overview', () => {
  const queue = { getJobCounts: vi.fn().mockResolvedValue({ waiting: 0, delayed: 0, active: 0, failed: 0 }) };

  it('passes the departments to every query and limits each to them', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const overview = await new OperationsOverviewService({ query } as never, queue as never).overview(SALES_ONLY);

    const calls = query.mock.calls as unknown as Array<[string, unknown[]]>;
    expect(calls).toHaveLength(7);
    for (const [sql, params] of calls) {
      expect(params.at(-1)).toEqual(['SALES']);
      expect(sql).toMatch(/ANY\(\$\d::text\[\]\)/);
    }
    // The sessions query already uses $1 and $2, so the departments are $3 there.
    expect(calls.find(([sql]) => sql.includes('AS taken_over'))![0]).toContain('ANY($3::text[])');
    expect(overview.departments).toEqual(['SALES']);
    expect(overview.categories_today.map((entry) => entry.category)).toEqual(['SALES']);
  });

  it('is unchanged for a caller without a limit', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const overview = await new OperationsOverviewService({ query } as never, queue as never).overview({ all: true });
    for (const [sql] of query.mock.calls as unknown as Array<[string]>) expect(sql).not.toContain('::text[]');
    expect(overview.departments).toBeNull();
    expect(overview.categories_today).toHaveLength(6);
  });
});

describe('reporting endpoints', () => {
  const controller = () => {
    const reporting = { summary: vi.fn().mockResolvedValue({}) };
    const operations = { overview: vi.fn().mockResolvedValue({}) };
    const models = { usage: vi.fn().mockResolvedValue({}) };
    const langfuse = { cost: vi.fn().mockResolvedValue({}) };
    return { target: new ReportingController(reporting as never, operations as never, models as never, langfuse as never), reporting, operations, models, langfuse };
  };

  it('pass the caller\'s departments to the summary and the overview', async () => {
    const { target, reporting, operations } = controller();
    await target.summary(person(['SALES']), '7');
    await target.overview(person(['SALES']));
    expect(reporting.summary).toHaveBeenCalledWith(7, SALES_ONLY);
    expect(operations.overview).toHaveBeenCalledWith(SALES_ONLY);
  });

  it('refuse model usage to an account limited to departments', async () => {
    const { target, models } = controller();
    await expect(target.modelUsage(person(['SALES']), '30')).rejects.toBeInstanceOf(ForbiddenException);
    expect(models.usage).not.toHaveBeenCalled();
  });

  it('refuse the AI cost to an account limited to departments', async () => {
    const { target, langfuse } = controller();
    await expect(target.aiCost(person(['SALES']), '30')).rejects.toBeInstanceOf(ForbiddenException);
    expect(langfuse.cost).not.toHaveBeenCalled();
    await target.aiCost(person([], 'SUPER_ADMIN'), '30');
    expect(langfuse.cost).toHaveBeenCalledWith(30);
  });

  it.each([
    ['an account without departments', person([])],
    ['a super admin', person([], 'SUPER_ADMIN')],
    ['the service token', {}],
  ])('show model usage to %s', async (_who, request) => {
    const { target, models } = controller();
    await target.modelUsage(request, '30');
    expect(models.usage).toHaveBeenCalledWith(30);
  });
});
