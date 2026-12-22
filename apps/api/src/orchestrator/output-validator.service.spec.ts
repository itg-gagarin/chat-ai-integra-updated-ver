import { describe, expect, it } from 'vitest';
import { OutputValidatorService } from './output-validator.service';

const validator = new OutputValidatorService();
const ID_REPLY = 'Terima kasih, pesan Anda sudah kami terima dan diteruskan ke tim terkait.';
const EN_REPLY = 'Thank you, we have received your message and forwarded it to the relevant team.';
const ZH_REPLY = '谢谢，我们已收到您的信息并转交给相关团队，他们会直接与您联系。';

describe('OutputValidatorService', () => {
  describe('rules that remain', () => {
    it('accepts a clean acknowledgement', () => {
      expect(validator.process(ID_REPLY, { expectedLanguage: 'id' })).toMatchObject({ valid: true, errors: [] });
    });

    it('rejects any square-bracket placeholder', () => {
      expect(validator.validate('Terima kasih [nama pelanggan].').errors).toContain('placeholder_text');
      expect(validator.validate('Hi [insert team], noted.').errors).toContain('placeholder_text');
    });

    it('rejects raw JSON and unwraps a JSON-wrapped message', () => {
      expect(validator.validate('{"answer":"halo"}').errors).toContain('accidental_json');
      const unwrapped = validator.process('{"message":"Terima kasih, pesan diteruskan."}');
      expect(unwrapped.text).toBe('Terima kasih, pesan diteruskan.');
      expect(unwrapped.warnings).toContain('json_wrapper_removed');
    });

    it('enforces the length limit and truncates on a sentence boundary', () => {
      const long = `${'Terima kasih atas pesan Anda. '.repeat(30)}`;
      const result = validator.process(long, { maxLength: 200 });
      expect(result.warnings).toContain('response_truncated');
      expect(result.text.length).toBeLessThanOrEqual(200);
      expect(result.valid).toBe(true);
    });

    it('rejects an empty or abnormal reply', () => {
      expect(validator.validate('').errors).toContain('empty_response');
      expect(validator.validate('  null ').errors).toContain('abnormal_response');
    });

    it('strips code fences and collapses stray blank lines', () => {
      const result = validator.process('```\nTerima kasih.\n\n\n\nPesan diteruskan.\n```');
      expect(result.text).toBe('Terima kasih.\n\nPesan diteruskan.');
    });
  });

  describe('reply language, corrected for zh', () => {
    it('accepts a Chinese reply to a Chinese sender', () => {
      expect(validator.validate(ZH_REPLY, { expectedLanguage: 'zh' }).errors).not.toContain('unexpected_response_language');
    });

    it('rejects an English reply to a Chinese sender — the v1 pipeline allowed this on purpose', () => {
      expect(validator.validate(EN_REPLY, { expectedLanguage: 'zh' }).errors).toContain('unexpected_response_language');
    });

    it('rejects a Chinese reply to an Indonesian or English sender', () => {
      expect(validator.validate(ZH_REPLY, { expectedLanguage: 'id' }).errors).toContain('unexpected_response_language');
      expect(validator.validate(ZH_REPLY, { expectedLanguage: 'en' }).errors).toContain('unexpected_response_language');
    });

    it('accepts each language against its own reply', () => {
      expect(validator.validate(ID_REPLY, { expectedLanguage: 'id' }).valid).toBe(true);
      expect(validator.validate(EN_REPLY, { expectedLanguage: 'en' }).valid).toBe(true);
      expect(validator.validate(ZH_REPLY, { expectedLanguage: 'zh' }).valid).toBe(true);
    });

    it('does not judge a very short reply', () => {
      expect(validator.validate('OK', { expectedLanguage: 'zh' }).errors).not.toContain('unexpected_response_language');
    });
  });

  describe('required link', () => {
    const LINK = 'https://career.integragroup-indonesia.com/career';

    it('accepts a reply that reproduces the link exactly', () => {
      expect(validator.validate(`Terima kasih. Lowongan ada di ${LINK}`, { requiredLink: LINK }).errors).not.toContain('missing_required_link');
    });

    it('rejects a reply that dropped the link', () => {
      expect(validator.validate('Terima kasih, lamaran Anda kami teruskan.', { requiredLink: LINK }).errors).toContain('missing_required_link');
    });

    it('rejects a mangled link rather than letting a wrong URL reach the sender', () => {
      expect(validator.validate('Lihat https://career.integragroup.com/career', { requiredLink: LINK }).errors).toContain('missing_required_link');
    });

    it('does not apply when no link is required', () => {
      expect(validator.validate('Terima kasih, pesan Anda kami terima.').errors).not.toContain('missing_required_link');
    });
  });

  describe('em dashes, which read as machine-written', () => {
    it('normalises them instead of rejecting an otherwise fine reply', () => {
      const result = validator.process('Terima kasih — pesan Anda sudah kami terima.', { expectedLanguage: 'id' });
      expect(result.text).not.toContain('—');
      expect(result.text).toBe('Terima kasih, pesan Anda sudah kami terima.');
      expect(result.warnings).toContain('em_dash_normalized');
      expect(result.valid).toBe(true);
    });

    it('handles an en dash the same way', () => {
      expect(validator.process('Pesan diterima – tim kami menindaklanjuti.').text).not.toContain('–');
    });

    it('leaves a reply without one untouched', () => {
      const result = validator.process('Terima kasih, pesan Anda sudah kami terima.');
      expect(result.warnings).not.toContain('em_dash_normalized');
    });
  });

  describe('telling the sender their message was unclear', () => {
    it.each([
      'Mohon maaf, pesan Anda kurang jelas. Mohon kirim ulang.',
      'Pesan Anda belum jelas, silakan tulis kembali.',
      'Sorry, your message is unclear. Please resend it.',
      'Could you please rephrase your question?',
    ])('rejects %s', (text) => {
      expect(validator.validate(text).errors).toContain('asks_sender_to_resend');
    });

    it('does not fire on an ordinary acknowledgement that mentions a message', () => {
      expect(validator.validate('Terima kasih, pesan Anda sudah kami terima dan diteruskan ke tim Sales.').errors)
        .not.toContain('asks_sender_to_resend');
    });

    it('does not fire on the caption-less file reply, which asks for detail rather than a resend', () => {
      const text = 'Terima kasih, berkas Anda sudah kami terima. Mohon sampaikan secara singkat kebutuhan Anda agar dapat kami arahkan ke tim yang tepat.';
      expect(validator.validate(text).errors).not.toContain('asks_sender_to_resend');
    });
  });

  describe('rules deliberately removed with the conversation engine', () => {
    it('no longer objects to a question in the reply', () => {
      expect(validator.validate('Terima kasih. Boleh dibantu dengan detail lain?', { expectedLanguage: 'id' }).valid).toBe(true);
    });

    it('no longer applies workflow, follow-up or policy-violation checks', () => {
      const result = validator.process('Terima kasih — pesan Anda kami teruskan. Ada lagi yang bisa kami bantu?', { expectedLanguage: 'id' });
      expect(result.errors).toEqual([]);
      expect(result).not.toHaveProperty('policy_violations');
    });
  });
});
