import { REPORT_TYPE, type ReportType } from '../orchestrator/misconduct-report';
import { policyCategories } from './category-list';

/**
 * What messages of one category are about, counted in the reports (2026-12-23). The list is part of
 * the category's definition and edited there; a policy published before it existed, or a category
 * nobody gave a list, runs on the one below. `report_type` marks a topic as a kind of report of
 * misconduct, in the group of the user's table it belongs to.
 */
export interface Topic { code: string; label: string; report_type?: ReportType | null }

const of = (report_type: ReportType, entries: Record<string, string>): Topic[] =>
  Object.entries(entries).map(([code, label]) => ({ code, label, report_type }));
const plain = (entries: Record<string, string>): Topic[] => Object.entries(entries).map(([code, label]) => ({ code, label }));

export const DEFAULT_TOPICS: Readonly<Record<string, readonly Topic[]>> = {
  HR: [
    ...of('employment', {
      labor_dispute: 'Perselisihan hubungan kerja', wages: 'Upah', overtime: 'Lembur', dismissal: 'PHK', discrimination: 'Diskriminasi',
      worker_rights: 'Hak pekerja', underage_worker: 'Pekerja di bawah umur', restricted_access: 'Pembatasan akses pekerja',
      work_under_threat: 'Bekerja di bawah ancaman',
    }),
    ...of('safety', { unsafe_conditions: 'Kondisi kerja tidak aman', protective_equipment: 'APD' }),
    ...of('conduct', { harassment: 'Pelecehan', intimidation: 'Intimidasi', bullying: 'Bullying' }),
    ...plain({
      leave: 'Cuti dan absensi', payroll_question: 'Pertanyaan gaji dan tunjangan', employee_question: 'Pertanyaan tentang karyawan',
      hr_services: 'Penawaran jasa untuk karyawan',
    }),
  ],
  INTERNAL_AUDIT: [
    ...of('fraud', {
      data_manipulation: 'Manipulasi data/harga', theft: 'Pencurian', embezzlement: 'Penggelapan', bribery: 'Suap', kickback: 'Kickback',
      gratification: 'Gratifikasi', markup: 'Mark-up', abuse_of_authority: 'Penyalahgunaan wewenang',
    }),
    ...of('data_leak', { confidential_data: 'Penyebaran data/informasi rahasia' }),
    ...plain({ hr_staff: 'Laporan tentang staf HR', audit_question: 'Pertanyaan audit atau kepatuhan' }),
  ],
  SALES: plain({
    price: 'Harga dan penawaran', product_info: 'Info produk dan katalog', custom_project: 'Pesanan custom atau proyek',
    order_status: 'Status pesanan dan pengiriman', product_complaint: 'Keluhan produk', service_complaint: 'Keluhan layanan',
    payment: 'Invoice dan pembayaran',
  }),
  SUPPLIER: plain({
    raw_material: 'Kayu dan bahan baku', finishing: 'Cat dan bahan finishing', hardware_packaging: 'Hardware dan kemasan',
    machinery: 'Mesin dan peralatan', services: 'Jasa dan subkontrak', existing_supply: 'Pesanan ke supplier yang sudah ada',
  }),
  JOB: plain({ application: 'Lamaran kerja', vacancy: 'Tanya lowongan', internship: 'Magang', application_status: 'Status lamaran' }),
  EXIM: plain({
    shipping_documents: 'Dokumen ekspor/impor', customs: 'Bea cukai', freight: 'Pengapalan dan kontainer', logistics_offer: 'Penawaran jasa logistik',
  }),
};

/** Given by the system, to one of HR's kinds of report about somebody in HR. */
export const HR_STAFF_TOPIC = 'INTERNAL_AUDIT/hr_staff';

type Definition = { topics?: readonly Topic[] } | null | undefined;

/** One category's list: its own when it has one, an emptied one included. OTHERS is told apart by its reasons. */
export function topicsOf(code: string, definition: Definition): Topic[] {
  if (code === 'OTHERS') return [];
  return (definition?.topics ?? DEFAULT_TOPICS[code] ?? []).map((topic) => ({ ...topic }));
}

/** A topic as it is stored and as the model answers it. */
export const topicId = (category: string, code: string): string => `${category}/${code}`;

type Document = Parameters<typeof policyCategories>[0];

/** Every topic a message can be given: those of the active categories. */
export function activeTopics(document: Document): Array<Topic & { id: string; category: string }> {
  const definitions = document?.categories?.definitions as Record<string, Definition> | undefined;
  return policyCategories(document).filter((category) => category.active)
    .flatMap(({ code }) => topicsOf(code, definitions?.[code]).map((topic) => ({ ...topic, id: topicId(code, topic.code), category: code })));
}

/** The kinds of report a topic of this category can belong to. */
export const reportTypesOf = (category: string): ReportType[] =>
  (Object.keys(REPORT_TYPE) as ReportType[]).filter((type) => REPORT_TYPE[type].category === category);
