import { describe, expect, it } from 'vitest';
import { asksSomething, asksWhoWeAre, isPureSalutation } from './salutation';

describe('isPureSalutation', () => {
  it.each([
    'Halo', 'halo kak', 'Halooo', 'Hi', 'hi there', 'Hello admin', 'Selamat pagi', 'selamat siang pak',
    'Pagi kak 🙏', 'Assalamualaikum', "Assalamu'alaikum wr wb", 'Permisi', 'Good morning', 'Hai min!',
    '您好', '你好！', '大家好',
  ])('greets back "%s"', (message) => {
    expect(isPureSalutation(message)).toBe(true);
  });

  it.each([
    // Acknowledgements share the classifier's `greeting` reason but are not salutations.
    'Terima kasih', 'makasih kak', 'Oke', 'ok siap', 'Thanks', 'noted', '谢谢',
    // A greeting that says something more is a message, handled as one.
    'Halo, mau tanya harga pintu', 'Selamat pagi, saya butuh plywood', 'Hi, do you sell doors?', '您好，请问有门吗',
    // Not greetings at all, or nothing to read.
    'test', 'kak', '[image]', '', '   ',
  ])('stays silent for "%s"', (message) => {
    expect(isPureSalutation(message)).toBe(false);
  });
});

describe('asksWhoWeAre', () => {
  it.each([
    'selamat pagi, apa benar ini dengan PT Integra Indocabinet?', 'Selamat siang dengan PT Integra group', 'dgn integra group?',
    'Selamat siang, apakah benar ini nomor dari Integra Group?', 'Apakah ini PT intertrend utama?', 'Hello, is this Integra Group?',
    'selamat pagi bapak/ibu.  dengan PT Integra Indocabinet Tbk?  terima kasih.',
  ])('recognises "%s"', (message) => expect(asksWhoWeAre(message)).toBe(true));

  it.each([
    'Terima kasih Integra', 'Integra', 'Halo', 'Apakah ini benar?', 'apa benar PT Integra membuka lowongan?',
    'Selamat siang, dengan PT Integra? Saya mau menawarkan cat', 'Is this Integra? I need doors', '', null,
  ])('leaves "%s" to the classifier', (message) => expect(asksWhoWeAre(message)).toBe(false));
});

describe('asksSomething', () => {
  it.each(['ada nomor telepon lokal yang bisa dihubungi kak?', 'saya mau bertanya', 'Are you there?'])('is a question: "%s"', (message) => expect(asksSomething(message)).toBe(true));
  it.each(['Terima kasih', 'oke siap kak', '?', '[image: a?b.png]', 'https://a.id/x?y=1', null])('is not: "%s"', (message) => expect(asksSomething(message)).toBe(false));
});
