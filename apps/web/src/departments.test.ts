import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canManagePics, canOpen, canSeeModelUsage, canWriteKnowledgeDocument, departmentPhrase, inScope, isLimited, limitOf, pageOf, scopeLabel, writableKnowledgeDepartments,
} from './departments.ts';

const sales = { role: 'ANALYST' as const, departments: ['SALES'] };
const two = { role: 'KNOWLEDGE_EDITOR' as const, departments: ['SALES', 'EXIM'] };
const unlimited = { role: 'VIEWER' as const, departments: [] };

describe('department scope of the signed-in user', () => {
  it('treats an empty list, a missing list and a super admin as every department', () => {
    assert.equal(isLimited(unlimited), false);
    assert.equal(isLimited({ role: 'ANALYST' }), false);
    assert.equal(isLimited({ role: 'SUPER_ADMIN', departments: ['SALES'] }), false);
    assert.equal(isLimited(null), false);
    assert.deepEqual(limitOf(two), ['SALES', 'EXIM']);
  });

  it('names the scope for the shell and the empty states', () => {
    assert.equal(scopeLabel(unlimited), 'All departments');
    assert.equal(scopeLabel(two), 'SALES, EXIM');
    assert.equal(inScope(unlimited), '');
    assert.equal(inScope(sales), ' in SALES');
    assert.equal(inScope(two), ' in SALES and EXIM');
    assert.equal(departmentPhrase(['SALES', 'HR', 'EXIM']), 'SALES, HR and EXIM');
  });

  it('shows model usage only to accounts without a limit', () => {
    assert.equal(canSeeModelUsage(unlimited), true);
    assert.equal(canSeeModelUsage(sales), false);
    assert.equal(canSeeModelUsage(undefined), false);
  });

  it('offers a limited editor only its own knowledge departments, never GENERAL or none', () => {
    const all = ['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM', 'GENERAL'];
    assert.deepEqual(writableKnowledgeDepartments(two, all), ['SALES', 'EXIM']);
    assert.deepEqual(writableKnowledgeDepartments(unlimited, all), all);
    assert.equal(canWriteKnowledgeDocument(two, 'SALES'), true);
    assert.equal(canWriteKnowledgeDocument(two, 'GENERAL'), false);
    assert.equal(canWriteKnowledgeDocument(two, null), false);
    assert.equal(canWriteKnowledgeDocument(unlimited, null), true);
  });
});

describe('what each role may open', () => {
  const as = (role: Parameters<typeof isLimited>[0] extends infer U ? NonNullable<U>['role'] : never, departments: string[] = []) => ({ role, departments });
  const opened = (user: Parameters<typeof canOpen>[0]) =>
    (['playground', 'rules', 'labels', 'settings', 'department', 'usage'] as const).filter((page) => canOpen(user, page));

  it('gives a department admin its own page and the playground, none of the other shared ones', () => {
    assert.deepEqual(opened(as('DEPARTMENT_ADMIN', ['HR'])), ['playground', 'department']);
  });

  it('gives staff and viewers the playground and no settings, and the AI costs when not limited to a department', () => {
    assert.deepEqual(opened(as('ANALYST', ['HR'])), ['playground']);
    assert.deepEqual(opened(as('VIEWER')), ['playground', 'usage']);
    assert.deepEqual(opened(null), []);
  });

  it('gives a super admin everything but the department page, and a limited editor only the playground', () => {
    assert.deepEqual(opened(as('SUPER_ADMIN')), ['playground', 'rules', 'labels', 'settings', 'usage']);
    assert.deepEqual(opened(as('RULE_EDITOR')), ['playground', 'rules', 'settings', 'usage']);
    assert.deepEqual(opened(as('RULE_EDITOR', ['HR'])), ['playground']);
  });

  it('knows which addresses belong to those pages', () => {
    assert.equal(pageOf('/rules'), 'rules');
    assert.equal(pageOf('/department'), 'department');
    assert.equal(pageOf('/usage'), 'usage');
    assert.equal(pageOf('/conversations'), null);
    // Settings holds everybody's own account, so the page itself decides what it shows.
    assert.equal(pageOf('/settings'), null);
  });

  it('lets a department admin change the PICs of its own department only', () => {
    assert.equal(canManagePics(as('DEPARTMENT_ADMIN', ['HR']), 'HR'), true);
    assert.equal(canManagePics(as('DEPARTMENT_ADMIN', ['HR']), 'SALES'), false);
    assert.equal(canManagePics(as('ANALYST', ['HR']), 'HR'), false);
    assert.equal(canManagePics(as('SUPER_ADMIN')), true);
  });
});
