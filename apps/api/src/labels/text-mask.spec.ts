import { describe, expect, it } from 'vitest';
import { MASK_TOKENS, maskContactDetails } from './text-mask';

// Synthetic placeholders only: no real number, address or link in the repository.
describe('maskContactDetails', () => {
  it.each([
    ['0812 3456 7890', '[phone]'],
    ['08123456789', '[phone]'],
    ['+62 812-3456-7890', '[phone]'],
    ['628123456789', '[phone]'],
    ['(021) 555-1234', '[phone]'],
    ['+1 415 555 0100', '[phone]'],
    ['0812.3456.7890', '[phone]'],
  ])('masks the phone number %s', (input, expected) => {
    expect(maskContactDetails(input)).toBe(expected);
  });

  it('masks a number inside a sentence and keeps the words around it', () => {
    expect(maskContactDetails('Tolong hubungi saya di 0812-3456-7890 ya, terima kasih.'))
      .toBe('Tolong hubungi saya di [phone] ya, terima kasih.');
  });

  it.each([
    ['Harga Rp 1.500.000 per unit', 'Harga Rp 1.500.000 per unit'],
    ['Pesan 250 pcs tanggal 2026-11-04', 'Pesan 250 pcs tanggal 2026-11-04'],
    ['Ukuran 1200x600 mm, tebal 18 mm', 'Ukuran 1200x600 mm, tebal 18 mm'],
    ['PO nomor 4500012345', 'PO nomor 4500012345'],
    ['PT. Integra, Rp.500 ribu', 'PT. Integra, Rp.500 ribu'],
  ])('leaves a price, date, size or order number alone: %s', (input, expected) => {
    expect(maskContactDetails(input)).toBe(expected);
  });

  it('masks email addresses', () => {
    expect(maskContactDetails('Kirim ke budi.santoso+po@contoh.co.id atau sales@example.test'))
      .toBe('Kirim ke [email] atau [email]');
  });

  it('masks a WhatsApp address as an email, not as a phone number and a link', () => {
    expect(maskContactDetails('628000000001@s.whatsapp.net')).toBe('[email]');
  });

  it('masks links with a scheme, a www prefix, or a bare domain', () => {
    expect(maskContactDetails('Katalog: https://example.test/katalog?id=7.')).toBe('Katalog: [link].');
    expect(maskContactDetails('lihat www.contoh.com/produk, ya')).toBe('lihat [link], ya');
    expect(maskContactDetails('toko kami tokopedia.com/integra-store')).toBe('toko kami [link]');
    expect(maskContactDetails('chat wa.me/628000000001')).toBe('chat [link]');
  });

  it('masks every kind in one burst, one bubble per line', () => {
    const burst = ['Halo', 'Saya Budi, 0812 0000 0001', 'email budi@example.test', 'web https://example.test'].join('\n');
    expect(maskContactDetails(burst)).toBe(['Halo', 'Saya Budi, [phone]', 'email [email]', 'web [link]'].join('\n'));
  });

  it('reads nothing as an empty string', () => {
    expect(maskContactDetails(null)).toBe('');
    expect(maskContactDetails(undefined)).toBe('');
    expect(maskContactDetails('')).toBe('');
  });

  it('uses the tokens the plan names', () => {
    expect(MASK_TOKENS).toEqual({ phone: '[phone]', email: '[email]', link: '[link]' });
  });
});
