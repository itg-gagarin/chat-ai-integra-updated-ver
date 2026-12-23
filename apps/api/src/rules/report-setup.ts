import { AUDIT_CATEGORY } from '../orchestrator/misconduct-report';
import { MAX_CHECKLIST_FIELDS, type RulePolicySnapshot } from './rule-policy.schema';

/**
 * The set-up of HR and Internal Audit from the user's table of 2026-12-23, applied once to the
 * policy that is live when this version first starts, so nobody has to type it into the dashboard.
 * It is published as a version of its own (RulePolicyService.applyReportSetup): the history shows
 * it, it can be rolled back, and it is never applied a second time over somebody's later edits.
 */
export const REPORT_SETUP_KEY = 'policy_setup.reports_2026_12_23';

type Definition = RulePolicySnapshot['categories']['categories']['definitions'][string];
type Checklist = NonNullable<RulePolicySnapshot['sales_intake']>['sales_intake']['checklists'] extends infer T ? NonNullable<T> extends Record<string, infer C> ? C : never : never;
type Part = Pick<Definition, 'summary' | 'includes' | 'excludes' | 'examples'>;

const HR: Part = {
  summary: 'Employee and HR matters, vendors selling HR services, and reports about employment, work safety and conduct: wages, overtime, dismissal, discrimination, unsafe work, harassment, intimidation, bullying.',
  includes: [
    'A report about employment: a labour dispute, unpaid wages or overtime, dismissal (PHK), discrimination, workers\' rights denied',
    'A report about underage workers, workers whose movement is restricted, or people working under threat',
    'A report about work safety (K3): unsafe working conditions, missing or inadequate protective equipment (APD)',
    'A report about conduct: harassment, intimidation or bullying by an employee, whether verbal, non-verbal or visual',
  ],
  excludes: [
    'Reports of fraud, corruption or kickbacks: manipulated data or prices, theft, embezzlement, bribes, gratification, mark-up, abuse of authority that causes a loss (that is INTERNAL_AUDIT)',
    'Reports that confidential data or information was spread (that is INTERNAL_AUDIT)',
  ],
  examples: [
    { text: 'Lembur saya bulan lalu tidak dibayar, dan waktu saya tanya malah diancam PHK.', language: 'id', why: 'A report about overtime pay and a threat of dismissal. Employment is HR.' },
    { text: 'Di area mesin potong tidak ada sarung tangan dan kacamata, sudah dua orang terluka.', language: 'id', why: 'Unsafe work without protective equipment (K3). HR.' },
    { text: 'Teman kerja saya terus mengejek dan mengancam saya di grup WhatsApp bagian.', language: 'id', why: 'Bullying and intimidation by a colleague. Conduct is HR.' },
  ],
};

const AUDIT: Part = {
  summary: 'Reports of fraud, corruption, kickbacks and leaked confidential data by an employee, from staff or outsiders, and questions about audit and compliance.',
  includes: [
    'Manipulated data or prices, false invoices, mark-up',
    'Theft or embezzlement of goods, money or company property',
    'A bribe, kickback, fee or gratification asked for, offered or taken, or money asked into a personal account',
    'Abuse of authority that causes a loss',
    'Confidential data or information spread or leaked',
    'Questions and documents about audit or compliance',
  ],
  excludes: [
    'Reports about wages, overtime, dismissal, discrimination, workers\' rights or work safety (that is HR)',
    'Reports of harassment, intimidation or bullying (that is HR)',
    'Customer complaints about products, invoices or a service, with no accusation against an employee (that is SALES)',
  ],
  examples: [
    { text: 'Saya karyawan gudang, supervisor saya sering menjual kayu produksi keluar tanpa izin.', language: 'id', why: 'Theft by an employee: fraud, so Internal Audit.' },
    { text: 'Staf pembelian Bapak meminta fee 5% ke rekening pribadinya supaya penawaran kami diterima.', language: 'id', why: 'A supplier reports a kickback asked by an employee. Internal Audit, not SUPPLIER.' },
    { text: 'Harga di invoice dinaikkan dari harga asli, selisihnya diambil orang dalam.', language: 'id', why: 'Mark-up and manipulated prices. Internal Audit.' },
    { text: 'Someone in your office is sending your customer price list to a competitor.', language: 'en', why: 'Confidential data leaked. Internal Audit.' },
  ],
};

/** Who, which department and where (the user's three questions, 2026-12-23). */
export const AUDIT_CHECKLIST: Checklist = {
  enabled: true,
  fields: [
    { key: 'reported_person', label: 'Siapa yang dilaporkan', questions: { id: 'Siapa yang dilaporkan?', en: 'Who is being reported?', zh: '被举报的人是谁？' } },
    { key: 'reported_department', label: 'Departemen', questions: { id: 'Dari departemen mana?', en: 'Which department are they in?', zh: '属于哪个部门？' } },
    { key: 'incident_location', label: 'Lokasi kejadian', questions: { id: 'Di mana kejadiannya?', en: 'Where did it happen?', zh: '事情发生在哪里？' } },
  ],
  messages: {
    opening: {
      id: 'Terima kasih sudah mempercayakan laporan ini kepada kami. Supaya bisa kami tangani, mohon bantu jawab yang Anda ketahui:',
      en: 'Thank you for trusting us with this report. To help us handle it, please answer what you know:',
      zh: '感谢您信任我们并反映此事。为便于处理，请就您所知回答以下问题：',
    },
    follow_up: { id: 'Baik, terima kasih. Bila Anda mengetahuinya:', en: 'Thank you, noted. If you know:', zh: '好的，谢谢您。如果您知道：' },
    handover: {
      id: 'Terima kasih. Laporan Anda sudah kami terima dan akan ditangani, dan tim terkait akan menghubungi Anda untuk informasi lebih lanjut.',
      en: 'Thank you. Your report has been received and will be handled, and the relevant team will contact you for further information.',
      zh: '谢谢您。您的举报已收到并将得到处理，相关团队会与您联系，以了解进一步的情况。',
    },
    handover_early: {
      id: 'Laporan Anda sudah kami terima dan akan ditangani, dan tim terkait akan menghubungi Anda untuk informasi lebih lanjut.',
      en: 'Your report has been received and will be handled, and the relevant team will contact you for further information.',
      zh: '您的举报已收到并将得到处理，相关团队会与您联系，以了解进一步的情况。',
    },
  },
};

/** What the dashboard can still save afterwards (rule-policy.editable.ts). */
const MOST_PHRASES = 40;
const MOST_EXAMPLES = 24;

/** Ours first, then what was there, once each. */
function joined(own: Definition, ours: Part): Definition {
  const phrases = (first: readonly string[], rest: readonly string[]) =>
    [...new Set([...first, ...rest].map((phrase) => phrase.trim()))].slice(0, MOST_PHRASES);
  return {
    ...own, summary: ours.summary,
    includes: phrases(ours.includes, own.includes), excludes: phrases(ours.excludes, own.excludes),
    examples: [...ours.examples, ...own.examples.filter((example) => !ours.examples.some((known) => known.text === example.text))].slice(0, MOST_EXAMPLES),
  };
}

/** The policy with the set-up in it, or null when it has no active Internal Audit to divide reports with. */
export function withReportSetup(live: RulePolicySnapshot): RulePolicySnapshot | null {
  const next = structuredClone(live);
  const { definitions } = next.categories.categories;
  const audit = definitions[AUDIT_CATEGORY];
  const hr = definitions.HR;
  const rule = next.routing.routing.rules.find((entry) => entry.category === AUDIT_CATEGORY);
  if (!audit || audit.active === false || !hr || !rule || !next.sales_intake) return null;

  // HR's old lines that say every report is its own, fraud and theft included, contradict the table.
  const everyReport = /misconduct|fraud|theft|pencurian/i;
  definitions.HR = joined({
    ...hr, includes: hr.includes.filter((phrase) => !everyReport.test(phrase)),
    examples: hr.examples.filter((example) => !/fraud|theft|pencurian/i.test(`${example.text} ${example.why}`)),
  }, HR);
  definitions[AUDIT_CATEGORY] = joined(audit, AUDIT);

  // The questions are the auto-reply, and the answers only ever reach a PIC in the forward.
  rule.auto_reply = true;
  rule.forward.enabled = true;
  const intake = next.sales_intake.sales_intake;
  const own = intake.checklists?.[AUDIT_CATEGORY];
  const known = new Set((own?.fields ?? []).map((field) => field.key));
  intake.checklists = {
    ...intake.checklists,
    [AUDIT_CATEGORY]: own?.fields.length
      ? { ...own, enabled: true, fields: [...own.fields, ...AUDIT_CHECKLIST.fields.filter((field) => !known.has(field.key))].slice(0, MAX_CHECKLIST_FIELDS) }
      : structuredClone(AUDIT_CHECKLIST),
  };
  return next;
}
