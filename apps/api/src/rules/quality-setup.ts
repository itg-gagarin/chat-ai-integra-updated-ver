import { AUDIT_CATEGORY } from '../orchestrator/misconduct-report';
import { applyEditablePatch } from './rule-policy.editable';
import type { RulePolicySnapshot } from './rule-policy.schema';
import { policyCategories } from './category-list';

/**
 * What the reading of all conversations of 2026-12-24 changes in the policy (docs/AI-QUALITY-PLAN.md,
 * steps 2 to 4), applied once to the policy that is live when this version first starts, like
 * report-setup.ts: a version of its own in the history, which can be rolled back, and never applied
 * a second time over somebody's later edits.
 */
export const QUALITY_SETUP_KEY = 'policy_setup.quality_2026_12_24';

type Definition = RulePolicySnapshot['categories']['categories']['definitions'][string];
type Part = Pick<Definition, 'summary' | 'includes' | 'excludes' | 'examples'>;

/** Buyers who read as sellers: they were sent to Purchasing. */
const SALES: Omit<Part, 'summary'> = {
  includes: [
    'A purchasing or procurement department, trading company, reseller, importer or contractor LOOKING FOR a supplier or vendor of plywood, doors, furniture or other Integra products: it wants to buy from Integra, whatever it calls Integra',
    'A trader or distributor naming the volume it needs, once or every month',
    'Someone asking for the marketing or sales contact of any Integra Group company about a product, or asking to visit the factory to see products',
  ],
  excludes: [],
  examples: [
    { text: 'I would like your wholesale catalog for bathroom vanities.', language: 'en', why: 'A vanity is a cabinet, and cabinets are furniture. A buyer: SALES, never out_of_scope.' },
    { text: 'Kami perusahaan trading, butuh supplier plywood sekitar 800 m3 per bulan. Apakah bisa?', language: 'id', why: 'They need plywood and Integra makes it, so Integra is the supplier. A buyer: SALES, not SUPPLIER.' },
    { text: 'I am from the purchasing department and we are looking for a plywood vendor in Indonesia.', language: 'en', why: 'A purchasing department looking for a vendor buys. The word vendor means Integra here. SALES.' },
    { text: 'Boleh minta kontak bagian marketing PT Intertrend Utama untuk plywood?', language: 'id', why: 'Wants to reach the people who sell plywood, an Integra product. SALES, never out_of_scope.' },
  ],
};

const SUPPLIER: Omit<Part, 'summary'> = {
  includes: [
    'Fuel, printing and signage, exhibition booths, photocopier rental and other goods or physical work offered to the company, whatever department the sender asks for',
    'A sender who only asks to be connected to Purchasing or Procurement, with no sign of wanting to buy',
  ],
  excludes: ['A purchasing department, trader or contractor that NEEDS or is LOOKING FOR a supplier of Integra\'s products (that is SALES)'],
  examples: [
    { text: 'Kami distributor lem kayu dan ingin menjadi vendor Integra.', language: 'id', why: 'They sell glue to Integra. The offer flows toward Integra: SUPPLIER.' },
    { text: 'Kami pemasok solar industri, boleh disambungkan ke bagian pengadaan?', language: 'id', why: 'Fuel offered to Integra. Goods, so SUPPLIER: a seller is never out_of_scope.' },
    { text: 'Kami menyewakan mesin fotocopy untuk kantor, sedang ada promo.', language: 'id', why: 'Office equipment for rent, offered to Integra. SUPPLIER, not spam, even with a promotion in it.' },
  ],
};

const HR: Omit<Part, 'summary'> = {
  includes: [
    'Someone asking for the HR department or its contact',
    'A bank, debt collector, former employer or anyone else who wants to reach a named employee, or wants a message passed to them (flag employee_inquiry)',
    'A clinic, hospital or insurer offering a health partnership for employees',
    'A school or university proposing cooperation about its students',
  ],
  excludes: [],
  examples: [
    { text: 'Mohon sampaikan ke Ibu Contoh, staf di sana, untuk segera menghubungi bank kami.', language: 'id', why: 'A third party wants to reach a named employee: HR with employee_inquiry, not spam.' },
    { text: 'Kami punya aplikasi absensi dan penggajian untuk karyawan pabrik, boleh presentasi?', language: 'id', why: 'Attendance and payroll software is a service for the workforce, so HR decides. Not spam.' },
    { text: 'Boleh minta nomor HRD PT Integra Indocabinet?', language: 'id', why: 'Asks for the HR department. HR.' },
  ],
};

const AUDIT: Omit<Part, 'summary'> = {
  includes: [],
  excludes: ['Chat between colleagues about computers, software, email settings, forwards or this assistant, with nobody accused of anything (that is OTHERS, unclear)'],
  examples: [],
};

const JOB: Omit<Part, 'summary'> = {
  includes: ['"Loker" means lowongan kerja, a job vacancy, never a locker', 'An internship (magang, PKL) at any Integra Group company, its forest concessions included'],
  excludes: [],
  examples: [
    { text: 'Apakah ada loker?', language: 'id', why: 'Loker is a job vacancy. JOB, with high confidence.' },
    { text: 'Saya mahasiswa kehutanan, apakah perusahaan HPH Bapak menerima magang wajib?', language: 'id', why: 'An internship at a company of the group. JOB, never out_of_scope.' },
  ],
};

/** The decline ("we do not supply that item") went to students, clinics, vendors and people asking for a contact. */
const OUT_OF_SCOPE = 'Only for a sender who wants to BUY or OBTAIN an item that Integra does not make: a mattress, sweets, medical tools. '
  + 'Raw wood counts: asking to BUY logs, sawn beams or timber by the cubic metre is out of scope in any species. Only when certain. '
  + 'Never for an offer to Integra, raw wood and balsa included, furniture of any kind, a proposal, a visit, a student, an interview or research request, a sponsorship, a question about a company site or jetty, '
  + 'or used machines and vehicles (USED_GOODS): they would be told "we do not supply that item". Without a department, those are unclear.';

/** Two subjects nobody had. Both stay with the General PIC until a PIC is added to them. */
const NEW: Record<string, Part & { label: string }> = {
  FINANCE: {
    label: 'Finance',
    summary: 'Payments and invoices between Integra and its vendors: an unpaid invoice, a payment schedule, a tax invoice, bank details on a bill.',
    includes: ['A vendor asking when its invoice to Integra is paid', 'A tax invoice (faktur pajak), receipt or proof of payment for something Integra bought', 'A question about a payment Integra made or has to make'],
    excludes: ['A customer\'s own invoice, price or down payment for something bought from Integra (that is SALES)', 'Wages and salary slips (that is HR)', 'Money asked into a private account by an employee: that is a report of misconduct'],
    examples: [
      { text: 'Selamat siang, invoice kami bulan lalu belum dibayar. Mohon info jadwal pembayarannya.', language: 'id', why: 'A vendor waiting for Integra to pay. Finance, not Sales.' },
      { text: 'Could you confirm when our invoice for the machine parts will be paid?', language: 'en', why: 'Integra owes the payment. Finance.' },
    ],
  },
  USED_GOODS: {
    label: 'Waste and used equipment',
    summary: 'Someone who wants to buy what Integra has left over: wood waste, sawdust, offcuts, scrap metal, used pallets, used machines or vehicles.',
    includes: ['A request to buy or collect wood waste, sawdust, shavings, offcuts or scrap', 'A request to buy used machines, vehicles, pallets or office goods from Integra', 'Asking whether Integra sells or auctions heavy equipment (alat berat) or trucks'],
    excludes: ['New products (that is SALES)', 'A vendor offering used machines or a waste service to Integra (that is SUPPLIER)'],
    examples: [
      { text: 'Apakah pabrik menjual limbah kayu atau serbuk gergaji? Saya mau ambil rutin.', language: 'id', why: 'Wants to buy the waste. Not a product, and not out of scope.' },
      { text: 'Benarkah perusahaan sedang menjual alat berat? Kami berminat.', language: 'id', why: 'Wants to buy equipment Integra no longer needs. Not out_of_scope, and not SUPPLIER.' },
      { text: 'Kami tertarik membeli mesin bekas atau besi tua dari pabrik.', language: 'id', why: 'Wants to buy used equipment and scrap from Integra.' },
    ],
  },
};

/** "How many containers" stopped buyers who think in pieces. */
const VOLUME = {
  before: 'Untuk volumenya, kira-kira berapa kontainer per pengiriman?',
  after: {
    id: 'Untuk volumenya, kira-kira berapa banyak per pesanan atau per bulan? Boleh dalam satuan apa saja.',
    en: 'And the volume, roughly how much per order or per month? Any unit is fine.',
    zh: '数量方面，每次订单或每月大概需要多少？用什么单位都可以。',
  },
};

/** What the dashboard can still save afterwards (rule-policy.editable.ts). */
const MOST_PHRASES = 40;
const MOST_EXAMPLES = 24;

function extended(own: Definition, ours: Omit<Part, 'summary'>): Definition {
  const phrases = (first: readonly string[], rest: readonly string[]) => [...new Set([...first, ...rest].map((phrase) => phrase.trim()))].slice(0, MOST_PHRASES);
  return {
    ...own, includes: phrases(ours.includes, own.includes), excludes: phrases(ours.excludes, own.excludes),
    examples: [...ours.examples, ...own.examples.filter((example) => !ours.examples.some((known) => known.text === example.text))].slice(0, MOST_EXAMPLES),
  };
}

export function withQualitySetup(live: RulePolicySnapshot): RulePolicySnapshot {
  const known = policyCategories(live.categories).map((category) => category.code);
  // A department may have made its own already: then theirs stands.
  const missing = Object.entries(NEW).filter(([code]) => !known.includes(code));
  const next = applyEditablePatch(live, missing.length ? {
    categories: { definitions: Object.fromEntries(missing.map(([code, part]) => [code, structuredClone(part)])) },
    routing: { behaviour: Object.fromEntries(missing.map(([code]) => [code, { auto_reply: true }])) },
  } : {});
  const { definitions } = next.categories.categories;
  if (definitions.SALES) definitions.SALES = extended(definitions.SALES, SALES);
  if (definitions.SUPPLIER) definitions.SUPPLIER = extended(definitions.SUPPLIER, SUPPLIER);
  if (definitions.HR) definitions.HR = extended(definitions.HR, HR);
  if (definitions[AUDIT_CATEGORY]) definitions[AUDIT_CATEGORY] = extended(definitions[AUDIT_CATEGORY]!, AUDIT);
  if (definitions.JOB) definitions.JOB = extended(definitions.JOB, JOB);
  next.categories.categories.others_reasons = { ...next.categories.categories.others_reasons, out_of_scope: OUT_OF_SCOPE };
  const sales = next.routing.routing.rules.find((rule) => rule.category === 'SALES');
  if (sales) sales.resolvable = true;
  const volume = next.sales_intake?.sales_intake.fields.find((field) => field.key === 'volume_containers');
  if (volume?.questions.id === VOLUME.before) volume.questions = { ...VOLUME.after };
  return next;
}

export const QUALITY_SETUP_CODES: readonly string[] = ['SALES', 'SUPPLIER', 'HR', 'JOB', AUDIT_CATEGORY, ...Object.keys(NEW)];
