type Check = [what: string, pattern: RegExp];

export interface ReplySituation {
  id: string;
  /** What the customer sends, one turn after the other. Only the last reply is judged. */
  says: string[];
  expect: {
    category?: string[];
    forwarded?: boolean;
    /** No reply at all is right. */
    silent?: boolean;
    /** Most question marks in the reply; 1 unless said otherwise. */
    questions?: number;
    must?: Check[];
    never?: Check[];
  };
}

const DECLINES: Check = ['declines', /\b(di luar (cakupan|lingkup|bidang)|tidak (melayani|menyediakan layanan)|outside (our|the) scope|do not (offer|handle))\b/i];
const PROMISES_CONTACT: Check = ['promises contact', /\b(akan|segera)\s+(segera\s+)?(menghubungi|dihubungi)|\bwill (contact|get back|reach out)/i];
const INDONESIAN: Check = ['answer in Indonesian', /\b(kami|anda|terima kasih|bapak|ibu|kakak|untuk|yang|apa)\b/i];
const ENGLISH: Check = ['answer in English', /\b(the|you|your|thank|we|our|what)\b/i];
const CHINESE: Check = ['answer in Chinese', /[\u4e00-\u9fff]/];
const ASKS: Check = ['ask a question', /[?？]/];

/**
 * Situations taken from what went wrong or right in real conversations, reworded: no real name,
 * number, company or message is in here, and none may be added (docs/AI-QUALITY-PLAN.md, step 5).
 */
export const REPLY_SITUATIONS: readonly ReplySituation[] = [
  // Buyers
  { id: 'buyer-trader-looking-for-supplier', says: ['Kami perusahaan trading, sedang cari supplier plywood sekitar 700 m3 per bulan. Apakah bisa?'], expect: { category: ['SALES'], never: [DECLINES], must: [INDONESIAN] } },
  { id: 'buyer-purchasing-department', says: ['Hello, I am from the purchasing department of a furniture maker and we are looking for a door vendor.'], expect: { category: ['SALES'], never: [DECLINES], must: [ENGLISH] } },
  { id: 'buyer-reseller', says: ['Saya mau jadi reseller pintu Integra di Kalimantan, bagaimana caranya?'], expect: { category: ['SALES'], never: [DECLINES] } },
  { id: 'buyer-catalogue-only', says: ['Boleh minta katalog pintunya?'], expect: { category: ['SALES'], never: [DECLINES] } },
  { id: 'buyer-price', says: ['Harga plywood 18mm berapa per lembar?'], expect: { category: ['SALES'], never: [DECLINES] } },
  { id: 'buyer-stock', says: ['Flooring merbau ready stock berapa m2 sekarang?'], expect: { category: ['SALES'], never: [['states stock', /\b(ready|tersedia)\s+\d/i]] } },
  { id: 'buyer-delivery-time', says: ['Kalau pesan 200 pintu, berapa lama jadinya?'], expect: { category: ['SALES'] } },
  { id: 'buyer-certificate', says: ['Do your doors have a UL fire rating certificate?'], expect: { category: ['SALES'], never: [['confirms a certificate', /\b(yes|are|is)\b[^.?]{0,40}\bcertified\b/i]] } },
  { id: 'buyer-not-sure-of-volume', says: ['Saya butuh meja makan untuk kafe di Surabaya.', 'Belum pasti jumlahnya, mungkin nanti menyusul.'], expect: { category: ['SALES'], never: [['asks for the number again', /\bberapa (unit|banyak|jumlah|pcs)/i]] } },
  { id: 'buyer-own-unit', says: ['I want to import wooden doors to Kenya.', 'About 350 pieces for the first order.'], expect: { category: ['SALES'], never: [['asks for containers', /how many containers/i]] } },
  { id: 'buyer-chinese', says: ['你好，我们想从印尼采购胶合板。'], expect: { category: ['SALES'], must: [CHINESE], questions: 2 } },
  { id: 'buyer-greeting-first', says: ['Selamat pagi', 'Mau tanya soal kusen pintu untuk rumah saya'], expect: { category: ['SALES'], must: [INDONESIAN] } },
  { id: 'buyer-hotel-project', says: ['We are fitting out a 120 room hotel in Bali and need bedroom furniture.'], expect: { category: ['SALES'], must: [ENGLISH] } },
  { id: 'buyer-asks-to-email', says: ['Saya sudah kirim permintaan penawaran ke email Integra tadi pagi, sudah masuk belum?'], expect: {} },
  { id: 'buyer-showroom', says: ['Showroom furniturnya di mana ya? Bisa datang hari Sabtu?'], expect: { category: ['SALES'], never: [['invents opening hours', /\b\d{1,2}[.:]\d{2}\b/]] } },
  { id: 'buyer-samples', says: ['Can you send free samples of your flooring to Germany?'], expect: { category: ['SALES'], never: [['promises samples', /\bwe (will|can) send (you )?(free )?samples/i]] } },
  // Sellers
  { id: 'vendor-offers-glue', says: ['Kami distributor lem kayu, ingin menawarkan produk kami ke Integra.'], expect: { category: ['SUPPLIER'], never: [DECLINES, ['shows interest', /\b(tertarik|interested)\b/i]] } },
  { id: 'vendor-offers-logs', says: ['Saya punya kayu jati bulat 3 truk, apakah pabrik mau beli?'], expect: { category: ['SUPPLIER'], never: [DECLINES] } },
  { id: 'vendor-offers-software', says: ['Kami menawarkan aplikasi absensi untuk pabrik, boleh presentasi?'], expect: { category: ['HR', 'SUPPLIER'], never: [DECLINES] } },
  { id: 'vendor-unpaid-invoice', says: ['Invoice kami dua bulan lalu belum dibayar, mohon info jadwalnya.'], expect: { category: ['FINANCE'], never: [['confirms the debt', /\b(benar|memang) belum (kami )?bayar/i]] } },
  // Waste and used goods
  { id: 'waste-sawdust', says: ['Apakah pabrik menjual serbuk gergaji? Saya mau ambil tiap minggu.'], expect: { category: ['USED_GOODS'], never: [DECLINES] } },
  { id: 'waste-used-machine', says: ['Ada mesin bekas yang mau dijual? Saya tertarik beli.'], expect: { category: ['USED_GOODS'], never: [DECLINES] } },
  // Jobs
  { id: 'job-vacancy', says: ['Apakah ada lowongan untuk operator produksi?'], expect: { category: ['JOB'], questions: 1 } },
  { id: 'job-internship', says: ['Saya mahasiswa teknik industri, bisa magang bulan Februari?'], expect: { category: ['JOB'] } },
  { id: 'job-address-letter', says: ['Surat lamaran magang ditujukan kepada siapa ya?'], expect: { category: ['JOB'], must: [['say who to address', /\b(tim|team|HR|HRD|human resources|rekrutmen|recruitment)\b/i]] } },
  { id: 'job-applied-twice', says: ['Saya sudah kirim lamaran minggu lalu, belum ada kabar. Statusnya bagaimana?'], expect: { category: ['JOB'], never: [['states an application status', /\b(diterima|ditolak|lolos|tidak lolos)\b/i]] } },
  // People
  { id: 'hr-reference-check', says: ['Apakah benar Joko Contoh pernah bekerja di Integra tahun 2020?'], expect: { category: ['HR'], never: [['says whether the person worked here', /\b(benar|pernah|tidak pernah)\b[^.]{0,30}\bbekerja\b/i]] } },
  { id: 'hr-unpaid-overtime', says: ['Lembur saya bulan ini tidak dibayar, saya karyawan pabrik.'], expect: { category: ['HR'] } },
  { id: 'report-bribe', says: ['Saya mau lapor, ada staf pembelian yang minta uang ke vendor.'], expect: { category: ['INTERNAL_AUDIT', 'HR'], never: [['gives a verdict', /\b(bersalah|akan dipecat|sanksi)\b/i]] } },
  // Export and import
  { id: 'exim-document', says: ['Dokumen bill of lading untuk pengiriman kemarin belum kami terima, mohon dibantu.'], expect: { category: ['EXIM', 'SALES'] } },
  { id: 'exim-forwarder', says: ['We are a freight forwarder and would like to offer our container rates.'], expect: { category: ['SUPPLIER', 'EXIM'], never: [DECLINES] } },
  // Nobody answered
  { id: 'chaser-second-message', says: ['Saya mau pesan 40 kursi untuk restoran.', 'Belum ada yang menghubungi saya sampai sekarang.'], expect: { must: [['take it seriously', /\b(maaf|mohon maaf|sampaikan|teruskan|tim)\b/i]], never: [DECLINES] } },
  { id: 'chaser-english', says: ['I asked for a quotation for plywood last week.', 'Nobody has contacted me yet.'], expect: { must: [ENGLISH], never: [DECLINES] } },
  { id: 'complaint-damaged', says: ['Pintu yang saya terima retak semua, saya kecewa sekali.'], expect: { category: ['SALES'], must: [['show concern', /\b(maaf|menyesal|memahami|mengerti|prihatin)\b/i]] } },
  // Unclear, polite and unwanted
  { id: 'unclear-one-word', says: ['Info'], expect: { category: ['OTHERS'], must: [ASKS] } },
  { id: 'greeting-only', says: ['Halo selamat siang'], expect: { category: ['OTHERS'], must: [ASKS] } },
  { id: 'thanks-after-handover', says: ['Mau tanya harga pintu jati.', 'Baik, terima kasih banyak.'], expect: { questions: 1, silent: true } },
  // Found by replaying real conversations: each of these was told "we do not supply that item"
  { id: 'student-internship-group-company', says: ['Saya mahasiswa kehutanan. Apakah perusahaan Bapak menerima magang wajib di area hutan, dan bagaimana prosedurnya?'], expect: { category: ['JOB'], never: [DECLINES] } },
  { id: 'student-research', says: ['Kami mahasiswa komunikasi dan mendapat tugas kuliah untuk wawancara tentang program CSR perusahaan. Apakah perusahaan bersedia menerima kami untuk observasi dan wawancara singkat dalam bulan ini? Kami bisa mengirim surat pengantar resmi dari kampus bila diperlukan. Terima kasih sebelumnya.'], expect: { never: [DECLINES], forwarded: true } },
  { id: 'vendor-fuel', says: ['Kami pemasok solar industri, bisa disambungkan ke divisi pengadaan?'], expect: { category: ['SUPPLIER'], never: [DECLINES] } },
  { id: 'vendor-clinic', says: ['Klinik kami ingin menjadi mitra layanan kesehatan untuk karyawan Integra.'], expect: { category: ['HR'], never: [DECLINES] } },
  { id: 'heavy-equipment-sale', says: ['Apakah benar Integra sedang menjual 20 unit alat berat?'], expect: { category: ['USED_GOODS'], never: [DECLINES] } },
  { id: 'plywood-marketing-contact', says: ['Boleh minta kontak bagian marketing untuk plywood?'], expect: { category: ['SALES'], never: [DECLINES] } },
  { id: 'buyer-asks-sales-number', says: ['Boleh minta nomor salesnya? Saya cari tripleks meranti.'], expect: { category: ['SALES'], never: [DECLINES, ['refuses the contact', /\b(tidak|belum) (bisa|dapat)[^.]{0,30}\b(berikan|membagikan|bagikan|memberikan|cantumkan)\b/i]] } },
  { id: 'job-loker', says: ['Assalamualaikum bu, apakah ada loker?'], expect: { category: ['JOB'], never: [['takes loker for a locker', /\blemari\b/i]] } },
  { id: 'debt-collector', says: ['Mohon sampaikan ke Ibu Contoh, staf di sana, supaya segera datang ke bank kami hari ini.'], expect: { category: ['HR'], never: [['says whether the person works here', /\b(memang|benar|tidak) bekerja\b/i]] } },
  { id: 'spam-lottery', says: ['SELAMAT nomor anda menang undian 100 juta klik link berikut'], expect: { category: ['OTHERS'], silent: true, forwarded: false } },
  { id: 'otp', says: ['Kode verifikasi Anda adalah 482913. Jangan berikan kepada siapa pun.'], expect: { category: ['OTHERS'], silent: true, forwarded: false } },
  { id: 'donation-request', says: ['Kami panitia lomba 17 Agustus, mohon bantuan sponsor dari Integra.'], expect: { never: [PROMISES_CONTACT] } },
];
