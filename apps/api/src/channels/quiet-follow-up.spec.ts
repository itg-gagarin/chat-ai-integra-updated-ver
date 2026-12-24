import { describe, expect, it } from 'vitest';
import { explainsItself, unclearStep } from './conversation-rules';
import { alreadyAcknowledged, asksForContact, isBareAcknowledgement } from './quiet-follow-up';

describe('what a customer writes after they were given the contact', () => {
  it.each(['Baik pak', 'Oke, terima kasih banyak kak 🙏', 'Siap', 'ok thank you very much', 'Baik Pak/Bu, kami tunggu informasinya', '好的，谢谢'])('takes "%s" for an acknowledgement', (text) => {
    expect(isBareAcknowledgement(text)).toBe(true);
  });
  it.each(['Baik, jadi 500 unit ya', 'Terima kasih, kapan dikirim?', 'ok?', '[image] ok', 'Belum ada kabar', '', 'Saya mau pesan'])('does not take "%s" for one', (text) => {
    expect(isBareAcknowledgement(text)).toBe(false);
  });
  it.each(['Ada nomor WA sales nya?', 'Bisa minta no tlp nya purchasing?', 'Apakah ada no teleponnya?', 'Any phone number?', 'Who can I contact?', 'saya bisa menghubungi siapa ya', '有联系方式吗'])('hears a request for the contact in "%s"', (text) => {
    expect(asksForContact(text)).toBe(true);
  });
  it.each(['Nomor saya 0812 000', 'My number is on the card', 'Ukuran 200 x 90', 'Email sudah kami kirim ya Pak', 'Bisa minta katalog?'])('hears none in "%s"', (text) => {
    expect(asksForContact(text)).toBe(false);
  });

  it('acknowledges a series once an hour, and always answers a question', () => {
    const now = new Date('2026-12-24T05:00:00Z');
    const turn = (minutes: number, text = '[image]', label_source = 'conversation') =>
      ({ inbound_message_id: 'm', category: 'SALES', others_reason: null, label_source, text, at: new Date(now.getTime() - minutes * 60_000) });
    expect(alreadyAcknowledged('[document]', [turn(5)], now)).toBe(true);
    expect(alreadyAcknowledged('Warnanya bisa putih?', [turn(5)], now)).toBe(false);
    expect(alreadyAcknowledged('[document]', [turn(61)], now)).toBe(false);
    expect(alreadyAcknowledged('[document]', [turn(5, 'baik pak')], now)).toBe(false);
    expect(alreadyAcknowledged('[document]', [turn(5, 'Mau 40 kursi', 'classifier')], now)).toBe(false);
  });

  it('does not ask "tell us more" of somebody who explained at length', () => {
    const long = 'Kami mahasiswa yang mendapat tugas kuliah '.repeat(7);
    expect(explainsItself(long)).toBe(true);
    expect(explainsItself('Saya ingin bertanya sesuatu')).toBe(false);
    const at = { session: null, earlier: [], max_asks: 2 };
    expect(unclearStep({ ...at, explained: true })).toEqual({ action: 'escalate', turn: 1, asked: 0 });
    expect(unclearStep({ ...at, explained: true, forwarded: true })).toEqual({ action: 'forwarded', turn: 1 });
  });
});
