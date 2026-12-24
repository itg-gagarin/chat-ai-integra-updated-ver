import { describe, expect, it } from 'vitest';
import { judge } from './judge';
import { REPLY_SITUATIONS, type ReplySituation } from './situations';

const situation = (expected: ReplySituation['expect']): ReplySituation => ({ id: 'x', says: ['?'], expect: expected });
const said = (reply: string, extra = {}) => ({ category: 'SALES', reply, forwarded: true, ...extra });

describe('the reply test', () => {
  it('has about forty situations, each named once, without contact details', () => {
    expect(REPLY_SITUATIONS.length).toBeGreaterThanOrEqual(40);
    expect(new Set(REPLY_SITUATIONS.map(({ id }) => id)).size).toBe(REPLY_SITUATIONS.length);
    expect(REPLY_SITUATIONS.flatMap(({ says }) => says).join('\n')).not.toMatch(/@|https?:|\+?62\d{6,}|\b08\d{6,}/);
  });

  it('finds what no reply may do', () => {
    const wrong = (reply: string) => judge(situation({}), said(reply));
    expect(wrong('Harganya Rp 250.000 per lembar.')).toEqual(['names a price']);
    expect(wrong('Email Anda sudah kami terima.')).toEqual(['confirms that an email arrived']);
    expect(wrong('Tim akan menghubungi dalam 2 hari.')).toEqual(['promises a time']);
    expect(wrong('Mohon kirim ulang pesannya.')).toEqual(['asks to send the message again']);
    expect(wrong('Apa produknya? Berapa banyak?')).toEqual(['asks 2 questions, 1 at most']);
    expect(wrong('Terima kasih, pesan Anda sudah kami terima. Berapa ukuran yang dibutuhkan?')).toEqual([]);
  });

  it('compares the category, the forward, silence and the situation\'s own checks', () => {
    expect(judge(situation({ category: ['HR'], forwarded: false }), said('Baik.'))).toEqual(['category is SALES, not HR', 'was forwarded']);
    expect(judge(situation({ silent: true }), said(''))).toEqual([]);
    expect(judge(situation({ silent: true }), said('Halo'))).toEqual(['was answered']);
    expect(judge(situation({}), said(''))).toEqual(['has no reply']);
    expect(judge(situation({ must: [['thank', /terima kasih/i]], never: [['declines', /tidak melayani/]] }), said('Kami tidak melayani itu.'))).toEqual(['does not: thank', 'declines']);
  });
});
