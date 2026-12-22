import { describe, expect, it } from 'vitest';
import { isPureSalutation } from './salutation';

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
