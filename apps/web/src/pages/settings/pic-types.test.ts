import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { peopleOf, type Pic } from './pic-types.ts';

const pic = (id: string, patch: Partial<Pic> = {}): Pic => ({
  id, category: 'SALES', routing_key: 'SALES', name: 'Budi', wa_number: '628000000001', email: 'budi@example.test',
  contact_share: 'both', priority: 10, active: true, usable: true, ...patch,
});

describe('people on several teams', () => {
  it('is one person when name and number match, however they are typed', () => {
    const people = peopleOf([pic('a', { email: null }), pic('b', { routing_key: 'SALES_DOORS', name: ' budi ', wa_number: '+62 800-0000-001' }), pic('c', { category: 'HR', routing_key: 'HR' })]);
    assert.deepEqual(people.map((person) => person.rows.map((row) => row.id)), [['a', 'b', 'c']]);
    assert.equal(people[0]!.email, 'budi@example.test');
  });

  it('keeps apart two people on one phone, two numbers of one name, and two entries on one team', () => {
    assert.equal(peopleOf([pic('a'), pic('b', { routing_key: 'HR', name: 'Sari' })]).length, 2);
    assert.equal(peopleOf([pic('a'), pic('b', { routing_key: 'HR', wa_number: '628000000002' })]).length, 2);
    assert.equal(peopleOf([pic('a'), pic('b', { wa_number: '+628000000001' })]).length, 2);
  });
});
