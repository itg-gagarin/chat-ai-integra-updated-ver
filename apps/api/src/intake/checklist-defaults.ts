/** What a new category's checklist starts with; edited per category in Category routing. */
export const DEFAULT_CHECKLIST_MESSAGES: Record<'opening' | 'follow_up' | 'handover' | 'handover_early', Record<'id' | 'en' | 'zh', string>> = {
  opening: {
    id: 'Terima kasih sudah menghubungi Integra Group. Supaya tim kami bisa membantu dengan tepat, kami tanya sedikit dulu ya.',
    en: 'Thank you for contacting Integra Group. So our team can help you properly, let me ask you one thing first.',
    zh: '感谢您联系 Integra Group。为了让我们的团队更好地协助您，先请教您一个问题。',
  },
  follow_up: { id: 'Baik, terima kasih.', en: 'Thank you, noted.', zh: '好的，谢谢您。' },
  handover: {
    id: 'Terima kasih, informasi Anda sudah kami teruskan ke tim terkait. Tim kami akan menghubungi Anda untuk menindaklanjuti.',
    en: 'Thank you, we have passed your information to the relevant team. They will contact you to follow up.',
    zh: '谢谢，我们已将您的信息转交相关团队，他们会与您联系跟进。',
  },
  handover_early: {
    id: 'Baik, kami teruskan pesan Anda ke tim terkait sekarang. Tim kami akan menghubungi Anda untuk menindaklanjuti.',
    en: 'Of course, we are passing your message to the relevant team now. They will contact you to follow up.',
    zh: '好的，我们现在就将您的信息转交相关团队，他们会与您联系跟进。',
  },
};

const ASK_FOR: Record<'id' | 'en' | 'zh', (label: string) => string> = {
  id: (label) => `Boleh dibantu informasinya: ${label}?`,
  en: (label) => `Could you tell us the following: ${label}?`,
  zh: (label) => `请告诉我们以下信息：${label}？`,
};

/**
 * A category's question as it goes out when the model has not worded it. What the team wrote may be
 * a note to the model ("nama lengkap, jangan tanya NIK"), which no customer should read: without a
 * question mark, the question's name is asked instead.
 */
export function writtenQuestion(field: { label: string; questions: Partial<Record<'id' | 'en' | 'zh', string>> }, language: 'id' | 'en' | 'zh'): string {
  const text = field.questions[language]?.trim() || field.questions.id?.trim() || '';
  return /[?？]\s*$/.test(text) ? text : ASK_FOR[language](field.label);
}
