import { describe, expect, it } from 'vitest';
import { hiddenMessages, messageRows } from './conversation-export.service';
import { hiddenContact, identityScrubber, namelessGreeting, scrubDeep } from './hidden-identity';

describe('the sender of a confidential conversation', () => {
  it('is an alias with the end of the number, and nothing at all of an email address', () => {
    expect(hiddenContact({ external_id: '6281234567890' })).toEqual({ display_name: 'Pelapor 7890', external_id: '••••7890' });
    expect(hiddenContact({ external_id: 'budi1234567890@x.test' })).toEqual({ display_name: 'Pelapor', external_id: '•••' });
    expect(hiddenContact({ external_id: null })).toEqual({ display_name: 'Pelapor', external_id: '•••' });
  });

  it('is taken out of a text however the number is written, and nobody else is', () => {
    const scrub = identityScrubber({ display_name: 'Rahmat Contoh', external_id: '6281234567890' });
    for (const written of ['6281234567890', '+62 812-3456-7890', '0812 3456 7890', 'rahmat  contoh', 'RAHMAT CONTOH']) expect(scrub(`dari ${written}.`)).toBe('dari •••.');
    expect(scrub('Pelakunya Rahmat Lain, 0812 3456 7891')).toBe('Pelakunya Rahmat Lain, 0812 3456 7891');
    expect(identityScrubber({ display_name: 'Ani', external_id: 'ani@x.test' })('Ani banyak, tulis ke ANI@x.test')).toBe('Ani banyak, tulis ke •••');
  });

  it('is not in an exported email either, and its file still opens', () => {
    const row = (direction: 'INBOUND' | 'OUTBOUND', content: object) => ({ id: direction, direction, role: 'USER', message_type: 'text', content, created_at: new Date() });
    const rows = hiddenMessages([
      row('INBOUND', { type: 'text', text: 'Budi Contoh here', quoted: 'budi@x.test', mail: { from: 'budi@x.test', from_name: 'Budi Contoh', to: [], cc: [] } }),
      row('OUTBOUND', { type: 'text', text: 'bare', sent: { text: 'Hello Budi,\n\nNoted.', to: ['budi@x.test'], cc: [] } }),
    ] as never, { display_name: 'Budi Contoh', external_id: 'budi@x.test' });
    const cells = JSON.stringify(messageRows(rows as never));
    expect(cells).not.toMatch(/budi/i);
    expect(cells).toContain('Hello,');
  });

  it('is not greeted by name, and links keep working', () => {
    expect(namelessGreeting('Hello Diana,\n\nThank you, Diana.')).toBe('Hello,\n\nThank you, Diana.');
    expect(namelessGreeting('Terima kasih, sudah kami terima.')).toBe('Terima kasih, sudah kami terima.');
    const at = new Date();
    expect(scrubDeep({ a: ['x budi@x.test'], file_link: 'https://f/budi@x.test', at, n: null }, identityScrubber({ display_name: null, external_id: 'budi@x.test' })))
      .toEqual({ a: ['x •••'], file_link: 'https://f/budi@x.test', at, n: null });
  });
});
