import type { ReportingSummary } from './reporting.service';

export type ReportLanguage = 'en' | 'id';

/** How a figure is written: a count, a percentage already times 100, seconds, or words. */
export type ReportUnit = 'count' | 'percent' | 'seconds' | 'text';
export type ReportValue = number | string | null;

export interface ReportColumn { label: string; unit: ReportUnit }
export interface ReportTable {
  title: string;
  columns: ReportColumn[];
  rows: ReportValue[][];
}
export interface ReportContent {
  language: ReportLanguage;
  title: string;
  /** What the figures cover: the departments, the period, when and by whom the file was made. */
  about: Array<[string, string]>;
  figures: Array<{ label: string; unit: ReportUnit; value: ReportValue }>;
  tables: ReportTable[];
  /** What a reader needs to know to read the figures right. */
  notes: string[];
}

const REASONS: Record<string, [en: string, id: string]> = {
  out_of_scope: ['Outside our product lines', 'Di luar lini produk kami'],
  spam: ['Spam and promotions', 'Spam dan promosi'],
  greeting: ['Greetings and thanks', 'Salam dan ucapan terima kasih'],
  media_no_caption: ['File without a caption', 'File tanpa keterangan'],
  admin: ['Automated (OTP, notices)', 'Otomatis (OTP, pemberitahuan)'],
  unclear: ['Could not be placed', 'Tidak bisa dikelompokkan'],
};

const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

/**
 * The Reporting page as a document. The Excel file and the PDF are both drawn from this, so they
 * can never disagree. Counts only: no customer's name, number or message is in it.
 */
export function reportContent(summary: ReportingSummary, options: { language: ReportLanguage; madeBy: string; madeAt: string; from: string; to: string }): ReportContent {
  const say = (en: string, id: string) => (options.language === 'id' ? id : en);
  const { totals, latency_seconds: latency } = summary;
  const conversations = say('Conversations', 'Percakapan');
  const replied = say('Replied', 'Dibalas');
  const listed = summary.categories.filter((row) => row.topics.length && row.conversations > 0);

  return {
    language: options.language,
    title: say('ITG-Assistant report', 'Laporan ITG-Assistant'),
    about: [
      [say('Departments', 'Departemen'), summary.departments ? summary.departments.join(', ') || '-' : say('All departments', 'Semua departemen')],
      [say('Period', 'Periode'), say(`${options.from} to ${options.to} (last ${summary.window_days} days)`, `${options.from} s.d. ${options.to} (${summary.window_days} hari terakhir)`)],
      [say('Made on', 'Dibuat pada'), `${options.madeAt} WIB`],
      [say('Made by', 'Dibuat oleh'), options.madeBy],
    ],
    figures: [
      { label: conversations, unit: 'count', value: totals.conversations },
      { label: say('Messages', 'Pesan'), unit: 'count', value: totals.messages },
      { label: say('Average time to first reply', 'Rata-rata waktu balasan pertama'), unit: 'seconds', value: latency.inbound_to_auto_reply.average },
      { label: say('Average time to a PIC', 'Rata-rata waktu sampai ke PIC'), unit: 'seconds', value: latency.inbound_to_pic.average },
      { label: say('Reached a PIC', 'Sampai ke PIC'), unit: 'percent', value: totals.forward_rate },
      { label: say('Needs review', 'Perlu ditinjau'), unit: 'percent', value: totals.manual_review_rate },
    ],
    tables: [
      {
        title: say('Conversations by category', 'Percakapan per kategori'),
        columns: [
          { label: say('Category', 'Kategori'), unit: 'text' }, { label: conversations, unit: 'count' },
          { label: 'WhatsApp', unit: 'count' }, { label: 'Email', unit: 'count' }, { label: say('Share', 'Porsi'), unit: 'percent' },
          { label: replied, unit: 'count' }, { label: say('To PIC', 'Ke PIC'), unit: 'count' }, { label: say('Review', 'Tinjau'), unit: 'count' },
          { label: say('Closed', 'Ditutup'), unit: 'count' }, { label: say('Resolved', 'Selesai'), unit: 'count' },
        ],
        rows: summary.categories.map((row) => [row.category, row.conversations, row.whatsapp, row.email, row.share, row.auto_replied, row.forwarded, row.needs_manual_review, row.closed, row.resolved]),
      },
      ...listed.map((category): ReportTable => {
        const grouped = category.topics.some((row) => row.group);
        return {
          title: say(`What ${category.category} conversations were about`, `Isi percakapan ${category.category}`),
          columns: [
            { label: say('Topic', 'Topik'), unit: 'text' },
            ...(grouped ? [{ label: say('Report type', 'Jenis laporan'), unit: 'text' as const }] : []),
            { label: conversations, unit: 'count' }, { label: 'WhatsApp', unit: 'count' }, { label: 'Email', unit: 'count' }, { label: say('Share', 'Porsi'), unit: 'percent' },
          ],
          rows: category.topics.map((row) => [
            row.label ?? say('Not specified', 'Tidak disebutkan'), ...(grouped ? [row.group] : []),
            row.conversations, row.whatsapp, row.email, share(row.conversations, category.conversations),
          ]),
        };
      }),
      ...(summary.others_reasons.some((row) => row.total > 0) ? [{
        title: say('Why conversations landed in OTHERS', 'Alasan percakapan masuk OTHERS'),
        columns: [
          { label: say('Reason', 'Alasan'), unit: 'text' as const }, { label: conversations, unit: 'count' as const },
          { label: say('Share', 'Porsi'), unit: 'percent' as const }, { label: replied, unit: 'count' as const },
        ],
        rows: summary.others_reasons.filter((row) => row.total > 0).map((row) => [REASONS[row.reason]?.[options.language === 'id' ? 1 : 0] ?? row.reason, row.total, row.share_of_others, row.auto_replied]),
      }] : []),
    ],
    notes: [
      say('Each conversation is counted once, in one category, by the day it started.', 'Setiap percakapan dihitung satu kali, dalam satu kategori, menurut hari mulainya.'),
      say('Closed and Resolved count what was settled in the period, whenever it started. A dash under Resolved means the category has no Resolved button.', 'Ditutup dan Selesai menghitung yang dituntaskan dalam periode ini, kapan pun mulainya. Tanda strip di kolom Selesai berarti kategori itu tidak memakai tombol Selesai.'),
    ],
  };
}

/** A value as the PDF prints it. */
export function reportText(value: ReportValue, unit: ReportUnit, language: ReportLanguage): string {
  if (value === null) return '–';
  if (typeof value === 'string') return value;
  const locale = language === 'id' ? 'id-ID' : 'en-US';
  const number = (amount: number, digits = 1) => amount.toLocaleString(locale, { maximumFractionDigits: digits });
  if (unit === 'percent') return `${number(value)}%`;
  if (unit !== 'seconds') return number(value);
  const [second, minute, hour] = language === 'id' ? ['dtk', 'mnt', 'jam'] : ['s', 'min', 'h'];
  if (value < 60) return `${number(value, 0)} ${second}`;
  if (value < 3600) return `${number(value / 60)} ${minute}`;
  return `${number(value / 3600)} ${hour}`;
}
