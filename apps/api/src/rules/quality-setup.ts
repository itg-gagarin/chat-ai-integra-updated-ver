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
  ],
  excludes: [],
  examples: [
    { text: 'Kami perusahaan trading, butuh supplier plywood sekitar 800 m3 per bulan. Apakah bisa?', language: 'id', why: 'They need plywood and Integra makes it, so Integra is the supplier. A buyer: SALES, not SUPPLIER.' },
    { text: 'I am from the purchasing department and we are looking for a plywood vendor in Indonesia.', language: 'en', why: 'A purchasing department looking for a vendor buys. The word vendor means Integra here. SALES.' },
  ],
};

const SUPPLIER: Omit<Part, 'summary'> = {
  includes: [],
  excludes: ['A purchasing department, trader or contractor that NEEDS or is LOOKING FOR a supplier of Integra\'s products (that is SALES)'],
  examples: [
    { text: 'Kami distributor lem kayu dan ingin menjadi vendor Integra.', language: 'id', why: 'They sell glue to Integra. The offer flows toward Integra: SUPPLIER.' },
  ],
};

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
    includes: ['A request to buy or collect wood waste, sawdust, shavings, offcuts or scrap', 'A request to buy used machines, vehicles, pallets or office goods from Integra'],
    excludes: ['New products (that is SALES)', 'A vendor offering used machines or a waste service to Integra (that is SUPPLIER)'],
    examples: [
      { text: 'Apakah pabrik menjual limbah kayu atau serbuk gergaji? Saya mau ambil rutin.', language: 'id', why: 'Wants to buy the waste. Not a product, and not out of scope.' },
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
  const sales = next.routing.routing.rules.find((rule) => rule.category === 'SALES');
  if (sales) sales.resolvable = true;
  const volume = next.sales_intake?.sales_intake.fields.find((field) => field.key === 'volume_containers');
  if (volume?.questions.id === VOLUME.before) volume.questions = { ...VOLUME.after };
  return next;
}

export const QUALITY_SETUP_CODES: readonly string[] = ['SALES', 'SUPPLIER', ...Object.keys(NEW)];
