import { describe, expect, it } from 'vitest';
import { maskWaNumber } from './channels.controller';
import { displayNumber } from './wa-number-mask';

describe('maskWaNumber', () => {
  it('keeps the country code and the last two digits only', () => {
    expect(maskWaNumber('628123456789')).toBe('6281••••••89');
  });

  it('masks a number carrying the WhatsApp suffix', () => {
    const masked = maskWaNumber('628123456789@s.whatsapp.net')!;
    expect(masked).not.toContain('@');
    expect(masked).not.toContain('3456');
  });

  it('never returns enough digits to dial', () => {
    for (const number of ['628123456789', '+62 812-3456-789', '6289999999999']) {
      expect(maskWaNumber(number)!.replace(/\D/g, '').length).toBeLessThanOrEqual(6);
    }
  });

  it('handles a missing or very short value', () => {
    expect(maskWaNumber(null)).toBeNull();
    expect(maskWaNumber('')).toBeNull();
    expect(maskWaNumber('123')).toBe('•••');
  });
});

describe('displayNumber', () => {
  it('drops WhatsApp address suffixes and keeps an email address whole', () => {
    for (const suffix of ['s.whatsapp.net', 'c.us', 'g.us', 'lid']) expect(displayNumber(`628123456789@${suffix}`)).toBe('628123456789');
    expect(displayNumber('budi@maju.test')).toBe('budi@maju.test');
  });
});
