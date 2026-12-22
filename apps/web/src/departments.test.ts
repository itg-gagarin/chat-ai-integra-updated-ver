import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canSeeModelUsage, canWriteKnowledgeDocument, departmentPhrase, inScope, isLimited, limitOf, scopeLabel, writableKnowledgeDepartments,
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
