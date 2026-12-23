import { describe, expect, it } from 'vitest';
import { DEFAULT_MISCONDUCT_REPORT_MESSAGES } from '../rules/rule-policy.schema';
import {
  AUDIT_MISCONDUCT_DESK, HR_MISCONDUCT_DESK, categoryForFlags, isMisconductDesk, misconductDeskFor, misconductReplyProblems, namesInMessage, reportCategory, reportsMisconduct,
} from './misconduct-report';

const WAREHOUSE = 'Saya karyawan gudang, supervisor saya Pak Joko sering menjual kayu produksi keluar tanpa izin. Saya takut kalau ketahuan.';
const GOOD_ID = 'Terima kasih sudah mempercayakan laporan ini kepada kami, kami turut prihatin atas hal ini. Laporan Anda sudah kami terima dan akan ditangani, dan tim terkait akan menghubungi Anda untuk informasi lebih lanjut.';

const check = (text: string, patch: Partial<Parameters<typeof misconductReplyProblems>[1]> = {}) => misconductReplyProblems(text, {
  language: 'id', senderMessage: WAREHOUSE, picNames: ['Rina Hartati'], approved: DEFAULT_MISCONDUCT_REPORT_MESSAGES.id, ...patch,
});

describe('misconduct report helpers', () => {
  it('files a report with its desk whatever category was chosen, and leaves every other message alone', () => {
    expect(reportsMisconduct(['misconduct_report'])).toBe(true);
    expect(reportsMisconduct(['employee_inquiry'])).toBe(false);
    expect(reportsMisconduct(undefined)).toBe(false);
    for (const [desk, filed] of [[HR_MISCONDUCT_DESK, 'HR'], [AUDIT_MISCONDUCT_DESK, 'INTERNAL_AUDIT']] as const) {
      expect(categoryForFlags('SALES', ['money_dispute', 'misconduct_report'], desk)).toBe(filed);
      expect(categoryForFlags('HR', ['misconduct_report'], desk)).toBe(filed);
      expect(categoryForFlags('OTHERS', ['misconduct_report'], desk)).toBe(filed);
      expect(categoryForFlags('SALES', ['employee_inquiry'], desk)).toBe('SALES');
      expect(categoryForFlags('HR', [], desk)).toBe('HR');
    }
  });

  it('knows the confidential desk by its routing key', () => {
    expect(isMisconductDesk('INTERNAL_AUDIT_MISCONDUCT')).toBe(true);
    expect(isMisconductDesk('HR_MISCONDUCT')).toBe(true);
    // An ordinary question to Internal Audit is not a report.
    expect(isMisconductDesk('INTERNAL_AUDIT')).toBe(false);
    expect(isMisconductDesk('HR')).toBe(false);
    expect(isMisconductDesk(null)).toBe(false);
  });

  it('sends reports to Internal Audit only while the policy has it as an active category', () => {
    const policy = (definitions: Record<string, { active?: boolean }>) => ({ categories: { definitions } });
    expect(misconductDeskFor(null)).toBe(HR_MISCONDUCT_DESK);
    expect(misconductDeskFor(policy({ HR: {} }))).toBe(HR_MISCONDUCT_DESK);
    expect(misconductDeskFor(policy({ HR: {}, INTERNAL_AUDIT: { active: false } }))).toBe(HR_MISCONDUCT_DESK);
    expect(misconductDeskFor(policy({ HR: {}, INTERNAL_AUDIT: {} }))).toBe(AUDIT_MISCONDUCT_DESK);
  });

  it("splits reports between HR and Internal Audit by the user's table (2026-12-23)", () => {
    const live = { categories: { definitions: { HR: {}, INTERNAL_AUDIT: {} } } };
    for (const [type, desk] of [
      ['employment', HR_MISCONDUCT_DESK], ['safety', HR_MISCONDUCT_DESK], ['conduct', HR_MISCONDUCT_DESK],
      ['fraud', AUDIT_MISCONDUCT_DESK], ['data_leak', AUDIT_MISCONDUCT_DESK], [null, AUDIT_MISCONDUCT_DESK],
    ] as const) expect(misconductDeskFor(live, reportCategory(type))).toBe(desk);
    // Never the department a message happened to be filed under.
    expect(misconductDeskFor(live, 'SALES')).toBe(AUDIT_MISCONDUCT_DESK);
    expect(misconductDeskFor({ categories: { definitions: { HR: {} } } }, reportCategory('fraud'))).toBe(HR_MISCONDUCT_DESK);
  });

  describe('namesInMessage', () => {
    it('reads a name after a form of address, in any case', () => {
      expect(namesInMessage(WAREHOUSE)).toContain('joko');
      expect(namesInMessage('mau lapor bu sinta minta uang')).toContain('sinta');
    });

    it('reads a capitalised word in the middle of a sentence and a Chinese name with a title', () => {
      expect(namesInMessage('Salesnya namanya Hendra minta DP ke rekening pribadi')).toContain('hendra');
      expect(namesInMessage('王经理要求我们给他回扣')).toContain('王经理');
    });

    it('does not read ordinary words, verbs after "kak", or a Title Case message as names', () => {
      expect(namesInMessage('kak mau tanya soal laporan')).toEqual([]);
      expect(namesInMessage('Saya Ingin Melaporkan Perbuatan Yang Tidak Menyenangkan Oleh Karyawan')).toEqual([]);
      expect(namesInMessage('Saya karyawan Integra di Semarang', 'Integra')).not.toContain('integra');
    });
  });

  describe('misconductReplyProblems', () => {
    it('refuses a reply that names Internal Audit', () => {
      for (const team of ['tim Internal Audit', 'Audit Internal', 'tim audit']) {
        expect(check(`Terima kasih, laporan Anda sudah kami terima dan diteruskan ke ${team}.`)).toContain('names_a_department');
      }
    });

    it('passes a caring reply that says it is confidential and names nobody', () => {
      expect(check(GOOD_ID)).toEqual([]);
    });

    it('passes the shipped template in every language', () => {
      for (const language of ['id', 'en', 'zh'] as const) {
        expect(check(DEFAULT_MISCONDUCT_REPORT_MESSAGES[language], { language })).toEqual([]);
      }
    });

    it('rejects the name of the person reported', () => {
      expect(check(`Laporan Anda tentang Pak Joko sudah kami terima dan ditangani secara rahasia.`)).toContain('names_reported_person');
    });

    it('rejects a phone number, an email, a link and a PIC name', () => {
      const problems = check('Laporan Anda ditangani secara rahasia. Hubungi Rina Hartati di 0812 3456 7890, rina@integra.co.id atau www.integra.co.id.');
      expect(problems).toEqual(expect.arrayContaining(['contains_phone_number', 'contains_email', 'contains_url', 'names_a_pic']));
    });

    it('rejects a promised sanction, a promised time and a verdict', () => {
      expect(check('Laporan Anda ditangani secara rahasia dan pelaku akan diberi sanksi.')).toContain('promises_outcome');
      expect(check('Laporan Anda ditangani secara rahasia dalam 3 hari kerja.')).toContain('promises_time');
      expect(check('Laporan Anda ditangani secara rahasia, perbuatan itu memang tidak dapat dibenarkan.')).toContain('judges_accusation');
      expect(check('Your report will be handled confidentially and the employee will be fired.', { language: 'en' })).toContain('promises_outcome');
      expect(check('Your report will be handled confidentially. We will reply tomorrow.', { language: 'en' })).toContain('promises_time');
    });

    describe('asking for more information (2026-12-11)', () => {
      it.each([
        ['id', 'Laporan Anda ditangani secara rahasia. Bila berkenan, Anda dapat menambahkan detail seperti waktu, tempat, atau bukti melalui chat ini.'],
        ['id', 'Laporan Anda ditangani secara rahasia. Silakan tambahkan kronologinya.'],
        ['id', 'Laporan Anda ditangani secara rahasia. Mohon informasi tambahan bila ada.'],
        ['id', 'Laporan Anda ditangani secara rahasia. Kirimkan foto kejadiannya ya.'],
        ['id', 'Laporan Anda ditangani secara rahasia. Boleh ceritakan lebih lanjut kejadiannya.'],
        ['id', 'Laporan Anda ditangani secara rahasia. Apakah ada saksi lain'],
        ['id', 'Laporan Anda ditangani secara rahasia. Kapan kejadiannya?'],
        ['en', 'Your report will be handled confidentially. Please share more details about what happened.'],
        ['en', 'Your report will be handled confidentially. Could you provide more information'],
        ['en', 'Your report will be handled confidentially. If you have any evidence, it will help.'],
        ['en', 'Your report will be handled confidentially. Let us know if anything else happens.'],
        ['id', 'Laporan Anda akan ditangani. Anda dapat menghubungi tim terkait untuk informasi lebih lanjut.'],
        ['id', 'Laporan Anda akan ditangani, dan tim terkait akan menghubungi Anda. Mohon kirimkan bukti yang Anda miliki.'],
        ['en', 'Your report will be handled, and the relevant team will contact you. Please send us any photos you have.'],
        ['zh', '您的举报将被保密处理。您可以补充时间和地点。'],
        ['zh', '您的举报将被保密处理。请提供更多信息。'],
        ['zh', '您的举报将被保密处理。如有证据请发送给我们。'],
      ] as const)('rejects a %s reply that asks: %s', (language, text) => {
        expect(check(text, { language })).toContain('asks_for_more_information');
      });

      it.each([
        ['id', 'Terima kasih sudah mempercayakan laporan ini kepada kami. Kami memahami ini tidak mudah untuk disampaikan. Laporan Anda sudah kami terima dan akan ditangani, dan tim terkait akan menghubungi Anda untuk informasi lebih lanjut.'],
        ['id', 'Terima kasih sudah menceritakan hal ini kepada kami. Laporan yang Anda kirim sudah kami terima dan akan ditangani secara rahasia, dan tim terkait akan menghubungi Anda.'],
        ['en', 'Thank you for trusting us with this report, and we are sorry you had to go through this. Your report has been received and will be handled, and the relevant team will contact you for further information.'],
        ['en', 'Thank you for letting us know. Your report has been received and will be handled, and our team will get in touch with you.'],
        ['zh', '感谢您信任我们并反映此事，我们对此深表关切。您的举报已收到并将得到处理，相关团队会与您联系，以了解进一步的情况。'],
      ] as const)('passes a caring %s reply that asks for nothing', (language, text) => {
        expect(check(text, { language })).toEqual([]);
      });
    });

    describe('overdone replies (2026-12-11)', () => {
      it('rejects the overdone reply the user objected to', () => {
        const overdone = 'Terima kasih sudah berani menyampaikan hal ini kepada kami. Kami turut prihatin dan sangat menyesal mendengar apa yang Anda alami, keselamatan dan kenyamanan Anda sangat penting bagi kami. Laporan Anda sudah kami terima dan akan ditangani oleh tim terkait secara rahasia.';
        expect(check(overdone)).toContain('overdone_empathy');
      });

      it.each([
        ['an exclamation mark', 'id', 'Terima kasih atas laporan Anda! Laporan Anda sudah kami terima dan akan ditangani.'],
        ['praise for courage', 'en', 'Thank you for being so brave. Your report has been received and will be handled.'],
        ['deep regret', 'en', 'We are deeply sorry to hear this. Your report has been received and will be handled.'],
        ['stacked concern', 'zh', '我们非常抱歉，您的安全和舒适对我们非常重要。您的举报已收到并将得到处理。'],
      ] as const)('rejects %s', (_label, language, text) => {
        expect(check(text, { language })).toContain('overdone_empathy');
      });

      it('rejects a reply of more than four sentences or sixty words', () => {
        const five = 'Terima kasih. Kami prihatin. Laporan diterima. Akan ditangani. Tim terkait akan menghubungi Anda.';
        expect(check(five)).toContain('too_long');
        const wordy = `Terima kasih sudah mempercayakan laporan ini kepada kami, ${'dan kami memahami situasi ini '.repeat(12)}dan laporan Anda akan ditangani.`;
        expect(check(wordy)).toContain('too_long');
      });
    });

    it('rejects sending the sender back to the person and a named department, and no longer requires the word confidential', () => {
      expect(check('Laporan Anda ditangani secara rahasia. Sebaiknya bicarakan dulu dengan atasan Anda.')).toContain('sends_sender_to_reported_person');
      expect(check('Laporan Anda sudah diteruskan ke HRD dan ditangani secara rahasia.')).toContain('names_a_department');
      // "Confidential" is allowed but no longer required: the user's wording does not use it.
      expect(check('Terima kasih, laporan Anda sudah kami terima dan akan ditangani.')).toEqual([]);
      expect(check('感谢您的反映，您的举报已收到并将得到处理。', { language: 'zh' })).toEqual([]);
    });
  });
});
