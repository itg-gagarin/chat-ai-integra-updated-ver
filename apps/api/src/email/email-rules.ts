import { z } from 'zod';

/**
 * How the assistant works on email (2026-12-22): what it asks, in one mail rather than one question
 * at a time, how often it answers, who is copied in and how it signs. The shipped values follow the
 * n8n workflow this channel replaces; admins change them in Settings, Email rules. WhatsApp keeps
 * its own rules (Category routing) and reads none of this.
 */

/** collect: ask until the details are in, then forward. once: one answer per thread, forwarded at once. */
export const EMAIL_FLOWS = ['collect', 'once'] as const;
export type EmailFlow = (typeof EMAIL_FLOWS)[number];
export type EmailLanguage = 'id' | 'en';

/** The key the complaint questions are kept under in an intake, beside the category codes. */
export const COMPLAINT_LIST = 'COMPLAINT';
/** What a report of misconduct to Internal Audit is asked. Its other mail is not: nobody is reported there. */
export const REPORT_LIST = 'REPORT';
const REPORT_CATEGORY = 'INTERNAL_AUDIT';
/** The Sales desk for projects. Without a PIC of its own the general Sales PIC receives them. */
export const PROJECT_DESK = 'SALES_PROJECT';

const Address = z.string().trim().toLowerCase().email().max(254);
const Addresses = z.array(Address).max(10).transform((list) => [...new Set(list)]);
const Text = (max: number) => z.string().trim().max(max);

const QuestionSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: Text(80).min(1),
  /**
   * What to ask: a note for the model, which writes the sentence (2026-12-23). The shipped questions
   * have both languages, worded to fit "could you share {…}"; one written in the dashboard has `id` alone.
   */
  ask: z.object({ id: Text(200).min(1), en: Text(200).default('') }),
  on: z.boolean(),
});
const QuestionsSchema = z.array(QuestionSchema).max(15)
  .refine((list) => new Set(list.map((entry) => entry.key)).size === list.length, 'Two questions have the same key');

const TeamSchema = z.object({
  flow: z.enum(EMAIL_FLOWS),
  signature: Text(80).refine((value) => !/[\r\n]/.test(value), 'One line only'),
  /** Copied in on every answer, where the customer sees them. */
  cc: Addresses,
  /** The PIC who receives the forward is copied in as well. */
  cc_pic: z.boolean(),
  guidance: Text(1500),
  questions: QuestionsSchema,
});

export const EmailRulesSchema = z.object({
  /** id_or_en: Indonesian mail in Indonesian, every other language in English. */
  language: z.enum(['id_or_en', 'en']),
  /** ai: the model words the answer. fixed: the approved text, with the questions filled in. */
  wording: z.enum(['ai', 'fixed']),
  /** The answer with this number is the last one, and the enquiry goes to the PIC with it. */
  max_replies: z.number().int().min(1).max(5),
  /** Hours without an answer from the customer before what was collected goes to the PIC. */
  idle_hours: z.number().int().min(1).max(168),
  /** Never answer a thread a colleague has written in; its new mail goes to the PIC. */
  stop_after_staff: z.boolean(),
  cc: Addresses,
  sorting: Text(4000),
  guidance: Text(3000),
  project: z.object({ on: z.boolean(), description: Text(1000), cc: Addresses }),
  complaint: z.object({ questions: QuestionsSchema, guidance: Text(1500) }),
  categories: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/), TeamSchema),
});

export type EmailQuestion = z.infer<typeof QuestionSchema>;
export type EmailTeam = z.infer<typeof TeamSchema>;
/** One team's part, as its department admin saves it (2026-12-23). */
export const EmailTeamSchema = TeamSchema;
export type EmailRules = z.infer<typeof EmailRulesSchema>;

const question = (key: string, label: string, id: string, en: string): EmailQuestion => ({ key, label, ask: { id, en }, on: true });
const team = (patch: Partial<EmailTeam>): EmailTeam => ({ flow: 'once', signature: '', cc: [], cc_pic: true, guidance: '', questions: [], ...patch });

export const DEFAULT_EMAIL_TEAM: EmailTeam = team({});

export const DEFAULT_EMAIL_RULES: EmailRules = {
  language: 'id_or_en',
  wording: 'ai',
  max_replies: 3,
  idle_hours: 24,
  stop_after_staff: true,
  cc: [],
  sorting: [
    'Anything a buyer asks for that is furniture or close to it is SALES, a mattress or spring bed included. Only what clearly has nothing to do with furniture or wood is out_of_scope.',
    'SUPPLIER is for companies offering materials, goods or machines for production. Companies offering other services (IT, marketing, logistics software, training) are OTHERS with others_reason unclear, so a person sees them.',
    'Offers of benefits, insurance or HR services, requests to verify an employee and mail from debt collectors are HR. Job applications, CVs and internships are JOB.',
    'A mail that only informs us while it asks somebody else to act is OTHERS with others_reason admin.',
  ].join('\n'),
  guidance: '',
  project: {
    on: true,
    description: 'The enquiry is for a building project: a hotel, resort, villa, apartment, hospital, office or school, FF&E or interior fit-out, a tender, or it comes from a developer, contractor or interior designer working on one ("proyek").',
    cc: [],
  },
  complaint: {
    guidance: 'Show that the trouble is understood before asking anything. Never admit fault and never say who caused it.',
    questions: [
      question('manufacture_date', 'Tanggal produksi', 'tanggal produksi barang', 'the manufacture date of the goods'),
      question('po_number', 'Nomor PO', 'nomor PO', 'the PO number'),
      question('defect', 'Detail kerusakan', 'penjelasan kerusakannya, dengan foto bila ada', 'a description of the defect, with photos if you have them'),
      question('replacement_quantity', 'Jumlah pengganti', 'jumlah yang perlu diganti', 'the quantity that needs replacing'),
      question('recipient', 'Nama dan alamat penerima', 'nama dan alamat penerima', 'the recipient name and address'),
      question('shipping_method', 'Metode pengiriman', 'metode pengiriman yang diinginkan', 'the shipping method you prefer'),
    ],
  },
  categories: {
    SALES: team({
      flow: 'collect', signature: 'Sales Support Team',
      questions: [
        question('items', 'Barang', 'barang atau produk yang dibutuhkan', 'the item or product you need'),
        question('material', 'Material', 'bahan atau jenis kayu yang diinginkan', 'the material or wood species you have in mind'),
        question('volume_containers', 'Volume', 'perkiraan volume, dalam kontainer bila sudah ada', 'the volume you expect, in containers if you know it'),
        question('certification', 'Sertifikasi', 'sertifikasi yang dibutuhkan, bila ada', 'any certification you require'),
        question('export_market', 'Negara tujuan', 'negara tujuan barang', 'the market the goods are for'),
        question('moq', 'MOQ', 'minimum order (MOQ) yang diharapkan', 'the minimum order quantity you expect'),
        question('lead_time', 'Lead time', 'waktu pengerjaan yang diharapkan', 'the lead time you expect'),
      ],
    }),
    SUPPLIER: team({
      signature: 'Purchasing Team',
      guidance: 'Thank them for the offer without accepting it or showing a preference.',
      questions: [
        question('company', 'Nama perusahaan', 'nama perusahaan Anda', 'your company name'),
        question('product', 'Produk dan spesifikasi', 'kategori produk atau material beserta spesifikasinya', 'the product or material category with its specifications'),
        question('moq', 'MOQ', 'minimum order (MOQ)', 'your minimum order quantity'),
        question('pricing', 'Struktur harga', 'struktur harga', 'your pricing structure'),
        question('certification', 'Sertifikasi', 'sertifikasi yang dimiliki, misalnya FSC', 'the certifications you hold, such as FSC'),
      ],
    }),
    JOB: team({ signature: 'Recruitment Team', guidance: 'Point them to the careers link, where vacancies are announced.' }),
    HR: team({ signature: 'HR Team', guidance: 'Only say that the mail was received and passed on. Confirm nothing about any person.' }),
  },
};

/** What is stored, over the shipped values. Anything unreadable falls back whole: half a rule set is worse. */
export function parseEmailRules(value: unknown): EmailRules {
  if (!value || typeof value !== 'object') return DEFAULT_EMAIL_RULES;
  const parsed = EmailRulesSchema.safeParse({ ...DEFAULT_EMAIL_RULES, ...value });
  return parsed.success ? parsed.data : DEFAULT_EMAIL_RULES;
}

let current = DEFAULT_EMAIL_RULES;
/** The rules in force, as last read from Settings (EmailChannelService.refreshRules). */
export const emailRules = (): EmailRules => current;
export function useEmailRules(value: unknown): EmailRules { current = parseEmailRules(value); return current; }

export const emailTeam = (category: string, rules = current): EmailTeam => rules.categories[category] ?? DEFAULT_EMAIL_TEAM;

/** The questions a category asks on WhatsApp, while they are switched on (SalesIntakeService provides them). */
let ownQuestions: (category: string) => EmailQuestion[] = () => [];
export function useCategoryQuestions(read: typeof ownQuestions): void { ownQuestions = read; }

/**
 * A category as email works it: one without email questions asks those it has switched on for
 * WhatsApp, so a department sets them once (the user, 2026-12-23), and waits for the answers as it
 * does there. Questions that are listed here but switched off mean that email asks nothing.
 */
export function workingTeam(category: string, rules = current): EmailTeam {
  const own = emailTeam(category, rules);
  const shared = own.questions.length || category === REPORT_CATEGORY ? [] : ownQuestions(category);
  return shared.length ? { ...own, flow: 'collect', questions: shared } : own;
}

function questionsOf(list: string, rules: EmailRules): EmailQuestion[] {
  if (list === COMPLAINT_LIST) return rules.complaint.questions;
  if (list !== REPORT_LIST) return workingTeam(list, rules).questions;
  const own = emailTeam(REPORT_CATEGORY, rules).questions;
  return own.length ? own : ownQuestions(REPORT_CATEGORY);
}

/** The questions switched on for a category, a complaint or a report, in their order. */
export function emailQuestions(list: string, rules = current): EmailQuestion[] {
  return questionsOf(list, rules).filter((entry) => entry.on);
}

/** Every question of a list, the ones switched off since included: their answers still have a name. */
export function emailQuestionLabel(list: string, key: string, rules = current): string | null {
  return questionsOf(list, rules).find((entry) => entry.key === key)?.label ?? null;
}

export function emailLanguage(detected: string | null | undefined, rules = current): EmailLanguage {
  return rules.language === 'id_or_en' && detected === 'id' ? 'id' : 'en';
}

/** Every address the rules copy in: colleagues, whatever domain they write from. */
export function copiedAddresses(rules = current): string[] {
  return [...new Set([...rules.cc, ...rules.project.cc, ...Object.values(rules.categories).flatMap((entry) => entry.cc)])];
}

/** Who is copied in on one answer. The recipient and the mailbox itself never are. */
export function replyCopies(input: {
  category: string | null; routing_key: string | null; pic_email: string | null; confidential: boolean; except: ReadonlyArray<string | null>;
}, rules = current): string[] {
  // A report of misconduct or a question about an employee stays between the sender and its desk.
  if (input.confidential) return [];
  const own = emailTeam(input.category ?? '', rules);
  const except = new Set(input.except.flatMap((entry) => entry ? [entry.trim().toLowerCase()] : []));
  const list = [
    ...(input.routing_key === PROJECT_DESK ? rules.project.cc : own.cc),
    ...(own.cc_pic && input.pic_email ? [input.pic_email.trim().toLowerCase()] : []),
    ...rules.cc,
  ];
  return [...new Set(list)].filter((address) => !except.has(address));
}
