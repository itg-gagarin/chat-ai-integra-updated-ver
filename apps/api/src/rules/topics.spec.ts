import { describe, expect, it } from 'vitest';
import { DEFAULT_TOPICS, HR_STAFF_TOPIC, choosable, contactTopic, topicId } from './topics';

const listOf = (category: string) => DEFAULT_TOPICS[category]!.map((topic) => ({ ...topic, id: topicId(category, topic.code) }));

describe('topics the model may choose', () => {
  it('are never about who is reported or who only wants a contact', () => {
    const offered = Object.keys(DEFAULT_TOPICS).flatMap(listOf);
    const ids = choosable(offered).map((topic) => topic.id);
    expect(ids).not.toContain(HR_STAFF_TOPIC);
    expect(ids.filter((id) => id.endsWith('_contact'))).toEqual([]);
    expect(offered.length - ids.length).toBe(5);
  });

  it('finds those who only want a contact by their words', () => {
    expect(contactTopic('SUPPLIER', ['Could you please connect me to your purchasing team?'], listOf('SUPPLIER'))).toBe('SUPPLIER/purchasing_contact');
    expect(contactTopic('SUPPLIER', ['Perkenalkan saya dari PT Contoh'], listOf('SUPPLIER'))).toBeNull();
    expect(contactTopic('SUPPLIER', ['Minta kontak Purchasing'], [])).toBeNull();
    expect(contactTopic('HR', ['Saya mau melaporkan pegawai', 'Saya diarahkan ke nomor ini'], listOf('HR'))).toBeNull();
    expect(contactTopic('JOB', ['Minta kontak'], listOf('JOB'))).toBeNull();
  });
});
