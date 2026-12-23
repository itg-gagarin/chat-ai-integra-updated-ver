import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  accountFormProblems, createPayload, disableBlocked, emptyAccountForm, formFromAccount, rolesFor, toggleDepartment, updatePatch, type AdminAccount,
} from './admin-users.ts';

const account = (patch: Partial<AdminAccount> = {}): AdminAccount => ({
  id: 'a', email: 'a@integra.test', display_name: 'A', role: 'ANALYST', status: 'ACTIVE', departments: ['SALES'],
  last_login_at: null, created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z', ...patch,
});

describe('account form', () => {
  it('names each problem before anything is sent, as the server would', () => {
    const problems = accountFormProblems({ ...emptyAccountForm(), email: 'not-an-email', password: 'short' }, false);
    assert.match(problems.email ?? '', /does not look right/);
    assert.match(problems.password ?? '', /at least 12/);
    assert.equal(problems.display_name, 'Enter a name.');
  });

  it('refuses departments on a super admin', () => {
    const problems = accountFormProblems({ ...formFromAccount(account()), role: 'SUPER_ADMIN' }, true);
    assert.match(problems.departments ?? '', /every department/);
  });

  it('does not ask for an email or a password when editing', () => {
    assert.deepEqual(accountFormProblems(formFromAccount(account()), true), {});
  });

  it('keeps departments in the server order', () => {
    assert.deepEqual(toggleDepartment(['SALES', 'HR', 'EXIM'], ['EXIM'], 'SALES', true), ['SALES', 'EXIM']);
    assert.deepEqual(toggleDepartment(['SALES', 'HR', 'EXIM'], ['SALES', 'EXIM'], 'SALES', false), ['EXIM']);
  });

  it('sends a lowercased email, and no departments for a super admin', () => {
    const payload = createPayload({ email: ' New@Integra.TEST ', display_name: ' New ', role: 'SUPER_ADMIN', departments: ['HR'], password: 'twelve-chars' });
    assert.deepEqual(payload, { email: 'new@integra.test', display_name: 'New', role: 'SUPER_ADMIN', departments: [], password: 'twelve-chars' });
  });

  it('sends only what changed when editing', () => {
    const before = account();
    assert.equal(updatePatch(before, formFromAccount(before)), null);
    assert.deepEqual(updatePatch(before, { ...formFromAccount(before), departments: ['SALES', 'EXIM'] }), { departments: ['SALES', 'EXIM'] });
    assert.deepEqual(updatePatch(before, { ...formFromAccount(before), role: 'SUPER_ADMIN' }), { role: 'SUPER_ADMIN', departments: [] });
  });
});

describe('disable', () => {
  const me = account({ id: 'me', role: 'SUPER_ADMIN', departments: [] });

  it('is not offered on your own account or on the last active super admin', () => {
    const other = account({ id: 'other', role: 'SUPER_ADMIN', departments: [] });
    assert.match(disableBlocked(me, 'me', [me, other]) ?? '', /your own account/);
    assert.equal(disableBlocked(other, 'me', [me, other]), null);
    assert.match(disableBlocked(other, 'x', [other, account()]) ?? '', /one active super admin/);
    assert.equal(disableBlocked(account(), 'me', [me]), null);
  });
});

describe('the roles on offer', () => {
  it('keeps the two older roles for accounts that already have one', () => {
    assert.deepEqual(rolesFor().map((role) => role.value), ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'ANALYST', 'VIEWER']);
    assert.ok(rolesFor('RULE_EDITOR').some((role) => role.value === 'RULE_EDITOR'));
  });
});
