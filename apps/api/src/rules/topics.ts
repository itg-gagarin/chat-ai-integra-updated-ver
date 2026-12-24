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
      background_check: 'Verifikasi riwayat kerja', employee_message: 'Penagihan atau pesan untuk karyawan',
      education: 'Kerja sama sekolah atau kampus', hr_services: 'Penawaran jasa SDM, pelatihan, atau kesehatan', hr_contact: 'Minta kontak HRD',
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
    payment: 'Invoice dan pembayaran', visit: 'Kunjungan pabrik atau showroom', sales_contact: 'Minta kontak Sales',
  }),
  SUPPLIER: plain({
    raw_material: 'Kayu dan bahan baku', finishing: 'Cat dan bahan finishing', hardware_packaging: 'Hardware dan kemasan',
    machinery: 'Mesin dan peralatan', services: 'Jasa dan subkontrak', rental: 'Kendaraan, sewa, dan transportasi',
    other_goods: 'Barang lainnya', existing_supply: 'Pesanan ke supplier yang sudah ada', purchasing_contact: 'Minta kontak Purchasing',
  }),
  JOB: plain({ application: 'Lamaran kerja', vacancy: 'Tanya lowongan', internship: 'Magang', application_status: 'Status lamaran' }),
  EXIM: plain({
    shipping_documents: 'Dokumen ekspor/impor', customs: 'Bea cukai', freight: 'Pengapalan dan kontainer', logistics_offer: 'Penawaran jasa logistik',
    exim_contact: 'Minta kontak EXIM',
  }),
  FINANCE: plain({ invoice: 'Status invoice dan pembayaran', tax: 'Dokumen pajak', billing: 'Penagihan ke Integra' }),
  USED_GOODS: plain({ heavy_equipment: 'Alat berat dan kendaraan bekas', scrap: 'Limbah dan sisa produksi', used_items: 'Barang bekas lainnya' }),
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

/** Somebody who only wants a contact. Most who offer or ask something want one too, so the model is not offered these. */
const CONTACT_TOPIC: Readonly<Record<string, string>> = {
  HR: 'HR/hr_contact', SALES: 'SALES/sales_contact', SUPPLIER: 'SUPPLIER/purchasing_contact', EXIM: 'EXIM/exim_contact',
};
const WANTS_CONTACT = /kontak|contact|hubungkan|dihubungi|sambungkan|connect|nomor|nomer|no\.? ?(telp|telepon|hp|wa)|phone|e-?mail|berbicara|talk to|speak (to|with)/i;

/** The topic of messages with no subject of their own that ask for a contact, while the list still has it. */
export function contactTopic(category: string, texts: readonly string[], topics: ReadonlyArray<{ id: string }>): string | null {
  const id = CONTACT_TOPIC[category];
  if (!id || !topics.some((topic) => topic.id === id) || texts.some((text) => /lapor|report/i.test(text))) return null;
  return texts.some((text) => WANTS_CONTACT.test(text)) ? id : null;
}

const NOT_CHOSEN: ReadonlySet<string> = new Set([HR_STAFF_TOPIC, ...Object.values(CONTACT_TOPIC)]);

/** Those the model may choose; whether a report is about HR's own staff the system knows by itself. */
export const choosable = <T extends { id: string }>(topics: readonly T[]): T[] => topics.filter((topic) => !NOT_CHOSEN.has(topic.id));

/** The kinds of report a topic of this category can belong to. */
export const reportTypesOf = (category: string): ReportType[] =>
  (Object.keys(REPORT_TYPE) as ReportType[]).filter((type) => REPORT_TYPE[type].category === category);
