# Label `misconduct_report`: laporan pelanggaran karyawan (rencana kerja)

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: agent. Dibuat: 2026-12-11.
Tugas PM: memantau dan meninjau, bukan mengeksekusi. **Status: selesai, di-push 2026-12-11.**

## 1. Latar belakang

Uji PM 2026-12-11 (Playground simulation, classifier asli). Laporan pelanggaran karyawan sudah masuk
HR, bukan departemen orang yang dilaporkan. Tetapi semuanya diberi label `employee_inquiry`, label
untuk pihak luar yang menanyakan atau memverifikasi karyawan (bank, penagih, leasing). Akibatnya:

- pelapor dari dalam, termasuk korban pelecehan, hanya menerima teks baku HR ("…diteruskan ke tim HR
  untuk ditinjau"), tanpa kepedulian dan tanpa kesan bahwa laporannya dirahasiakan;
- laporan masuk ke PIC HR biasa, sama dengan pertanyaan cuti. Bila yang dilaporkan orang HR sendiri,
  laporan jatuh ke tim itu.

Kasus uji: sales minta DP ke rekening pribadi, purchasing minta fee 5%, karyawan gudang melapor rekan
mencuri bahan, warga melapor karyawan mabuk, staf mengalami pelecehan oleh atasan. Semua HR +
`employee_inquiry` + teks baku. Komplain sopir kasar → SALES (tidak diubah di sini).

## 2. Keputusan user (2026-12-11)

| Topik | Keputusan |
|---|---|
| Label | Label baru `misconduct_report` untuk laporan pelanggaran atau perbuatan tidak menyenangkan oleh karyawan. |
| Contoh dari user | "Saya karyawan gudang, supervisor saya sering menjual kayu produksi keluar tanpa izin. Saya takut kalau ketahuan." dan "Saya ingin melaporkan perbuatan yang tidak menyenangkan oleh karyawan". |
| Penerima | **PIC khusus pelanggaran**: routing key `HR_MISCONDUCT` di bawah HR, diatur di Settings → PIC. Bila kosong, jatuh ke PIC HR biasa. |
| Balasan | **Ditulis AI**, lebih personal dan menunjukkan kepedulian, **tanpa kontak PIC**. |
| Cakupan pelapor | **Karyawan dan pihak luar** (customer, vendor, warga). `employee_inquiry` tetap hanya untuk pihak luar yang menanyakan/memverifikasi data karyawan. |

## 3. Spesifikasi

### 3.1 Klasifikasi
- `MESSAGE_FLAGS` (`packages/shared/src/constants.ts`) mendapat `misconduct_report`, dengan definisi di
  `rule/categories.yaml` (bagian flag): seseorang (karyawan atau pihak luar) melaporkan perbuatan
  karyawan Integra: kecurangan, pencurian, pungli/fee, penyalahgunaan wewenang, pelecehan,
  intimidasi, perilaku tidak menyenangkan; dengan atau tanpa nama.
- Pembeda dengan `employee_inquiry`: menanyakan/memverifikasi data seseorang (status kerja, alamat,
  gaji) = `employee_inquiry`; melaporkan perbuatan = `misconduct_report`. Bila keduanya muncul,
  `misconduct_report` menang (lihat §3.3).
- Kategori: laporan pelanggaran adalah **HR** apa pun pengirimnya (customer melapor sales, vendor
  melapor purchasing). Tambahkan ke definisi HR, contoh (termasuk dua contoh user), dan
  discriminator yang relevan (HR vs SALES, HR vs SUPPLIER) di `categories.yaml`.
- Batas yang tetap: komplain layanan atau produk tanpa tuduhan pelanggaran (sopir kasar saat bongkar
  muat, barang rusak) tetap SALES. Catat di discriminator. Jangan mengubah perilaku ini.
- Perbaiki contoh usang di definisi HR ("the sender is told nothing"), yang sejak `a34ee74` tidak
  benar lagi.
- Pengaman di kode (bukan hanya prompt): bila flag `misconduct_report` ada, pesan diperlakukan
  sebagai HR untuk routing walaupun kategori dari model lain. Agent memilih cara yang konsisten
  (mis. disamakan di `settle` atau di router) dan melaporkannya.

### 3.2 Routing
- `misconduct_report` → routing key `HR_MISCONDUCT`. Bila tidak ada PIC aktif di key itu, jatuh ke
  PIC HR (`HR`), lalu rantai fallback biasa. Catat alasan fallback seperti routing produk Sales.
- Matter percakapan menyimpan routing key itu, sehingga pesan susulan di-relay ke PIC yang sama,
  bukan ke PIC HR biasa.
- Settings → PIC harus bisa menambah PIC dengan routing key `HR_MISCONDUCT` (cek apakah UI routing
  key sudah mendukung kategori non-SALES; bila belum, tambahkan seminimal mungkin).
- Email forward diberi penanda jelas, mis. subjek diawali "[Laporan pelanggaran – rahasia]".

### 3.3 Balasan
- Ditulis model (purpose `reply` yang ada, atau purpose baru bila perlu), personal dan peduli, dalam
  bahasa pelapor, **tanpa kontak PIC**.
- Aturan isi (di prompt dan divalidasi di kode bila bisa):
  - mengakui laporan diterima dan akan ditangani tim terkait secara **rahasia**;
  - tidak membenarkan, membantah, atau menilai tuduhan; tidak menyebut nama orang yang dilaporkan;
  - tidak menjanjikan sanksi, hasil, atau waktu tertentu;
  - tidak meminta pelapor menghubungi orang yang dilaporkan; tidak memberi nomor atau email;
  - untuk korban (pelecehan, intimidasi) boleh menyampaikan kepedulian dan bahwa keselamatannya
    diperhatikan; boleh mengajak menambahkan detail (waktu, tempat, bukti) bila mau.
- Gagal validasi atau gagal model → teks baku baru `response-policy.yaml` →
  `misconduct_report` (id/en/zh), bisa diubah dari dashboard.
- Urutan: `misconduct_report` mengalahkan `employee_inquiry` (yang tetap teks baku HR tanpa kontak).
- Status percakapan setelah balasan tanpa kontak: HANDED_OVER (pesan susulan di-relay diam-diam ke
  PIC pelanggaran), sama seperti `employee_inquiry`.
- `LOCKED_INVARIANTS` (`rule-policy.editable.ts`) dan `rule/README.md` diperbarui.

### 3.4 Dashboard dan Playground
- Label flag: "misconduct report" / "laporan pelanggaran" di thread, export, Playground, rule
  simulator (`sim-labels.ts`, `conversation-thread.ts`, `conversation-export.service.ts`).
- Playground simulation, preview, dan rule simulator memakai jalur yang sama (bukan salinan).

### 3.5 Test
- Klasifikasi: prompt memuat flag dan contoh; `settle`/router memaksa HR bila flag ada.
- Routing: `HR_MISCONDUCT` dipakai bila ada PIC; fallback ke `HR`; matter menyimpan key; relay susulan.
- Balasan: dibuat model tanpa kontak; validasi menolak nama orang yang dilaporkan / nomor / janji →
  teks baku; `misconduct_report` + `employee_inquiry` → jalur misconduct; `employee_inquiry` saja →
  tetap teks baku HR (regresi).
- Email: subjek berpenanda.
- Semua test lama lulus; `tsc` api/web/worker; `vite build`; `check-ui.sh`.

## 4. Kriteria selesai
- Test dan build lulus; uji skenario PM lewat Playground (classifier + model asli, tanpa kirim):
  dua contoh user, lima kasus uji §1, sopir kasar tetap SALES, bank verifikasi karyawan tetap
  `employee_inquiry`.
- Tidak ada WhatsApp/email sungguhan; `channels.controller.ts` dan `ui-reference/` tidak disentuh;
  tidak commit tanpa izin user.

## 5a. Perubahan 2026-12-22: ke Internal Audit

Keputusan user: laporan pelanggaran masuk Internal Audit, bukan HR. Menggantikan baris "Penerima" di
§2 dan catatan visibilitas HR di §5.

- Berlaku begitu kategori dengan kode persis `INTERNAL_AUDIT` dipublikasikan dan aktif. Sebelum itu,
  atau bila diarsipkan, laporan tetap ke `HR_MISCONDUCT` seperti dulu (`misconductDeskFor`).
- Kategori `INTERNAL_AUDIT`, desk `INTERNAL_AUDIT_MISCONDUCT`. PIC Internal Audit biasa yang menerima;
  tidak ada PIC yang perlu didaftarkan di desk itu. Desk terpisah agar pertanyaan audit biasa tidak
  ikut diberi penanda laporan.
- Tanpa PIC aktif: tidak ke HR, tidak ke PIC umum. Tidak terkirim dan muncul peringatan. Pelapor tetap
  dibalas.
- Balasan, penanda subjek, tanpa CC/BCC, dan larangan membawa konteks: tidak berubah.
- Percakapan lama di `HR_MISCONDUCT` diselesaikan PIC yang memegangnya dan tetap terlihat oleh HR.
- Agar HR tidak bisa membaca laporan baru, kategori harus ditandai **Confidential**.
- PIC di `HR_MISCONDUCT` tidak menerima laporan baru lagi.

## 5b. Perubahan 2026-12-23: dibagi menurut jenis laporan

Tabel dari user, menggantikan "semua laporan ke Internal Audit" di §5a. Model mengisi `report_type`,
kode menentukan tujuannya (`REPORT_TYPE` di `misconduct-report.ts`).

| Jenis | `report_type` | Tujuan |
|---|---|---|
| Ketenagakerjaan | `employment` | HR |
| Keselamatan dan kesehatan kerja (K3) | `safety` | HR (tabel: HRD/HSE) |
| Etika dan perilaku | `conduct` | HR |
| Fraud, korupsi, kickback | `fraud` | Internal Audit |
| Kerahasiaan data | `data_leak` | Internal Audit (tabel: Internal Audit/Legal) |

- Jenis belum jelas: Internal Audit. Cocok dengan beberapa jenis: `fraud` atau `data_leak` yang menang.
- HSE dan Legal belum menerima apa pun: belum ada keputusan apakah mereka penerima utama atau tambahan.
- Jenis laporan ditulis di depan ringkasan, jadi terbaca di email PIC. Kolom `topic` (migrasi 036) menyimpan rinciannya, lihat §5c.
- Kalimat pertanyaan dan penutup ditulis AI, satu pertanyaan per pesan, untuk semua kategori yang menyalakan
  pertanyaannya (keputusan user 2026-12-23). Isian di dashboard hanya konteks. `SALES_INTAKE_REPLY_MODE=template`
  mematikannya. Laporan ke Internal Audit diperiksa `reportQuestionProblems`; bila gagal,
  teks yang disetujui di dashboard yang dikirim.
- Email (2026-12-23): kategori tanpa pertanyaan email sendiri memakai pertanyaan WhatsApp-nya bila dinyalakan, semua
  dalam satu email. Laporan ke Internal Audit lewat email langsung diteruskan, dan pertanyaannya ikut di balasan.
- Laporan tentang orang HR sendiri masuk Internal Audit, apa pun jenisnya (keputusan user 2026-12-23). AI mengisi
  `reports_hr`; jawaban "HRD" pada pertanyaan departemen juga cukup. Selama `INTERNAL_AUDIT` belum aktif tetap ke HR.
  Laporan yang baru belakangan menyebut orang HR sudah terlanjur dibaca HR; pesan berikutnya pindah ke Internal Audit.

## 5c. Perubahan 2026-12-23: tiga pertanyaan, rincian topik, penyiapan otomatis

- **Tiga pertanyaan Internal Audit** (siapa, departemen mana, di mana), sekaligus dalam satu pesan, hanya
  di WhatsApp dan hanya untuk laporan pelanggaran. Teksnya checklist `INTERNAL_AUDIT` di Category routing.
  Laporan diteruskan bersama jawabannya; langsung diteruskan bila pelapor tidak bisa menjawab, minta orang,
  mengancam, atau menagih; dan setelah 1 jam tanpa balasan. Semua pesan selama itu termasuk laporan yang sama,
  apa pun kategori yang dibaca AI, dan kata-kata pelapor sebelumnya ikut di ringkasan. Laporan yang jenisnya baru
  jelas kemudian dan ternyata milik HR diserahkan ke `HR_MISCONDUCT`. Lewat email tidak ada pertanyaan.
- **Topik** (`rules/topics.ts`): AI memilih satu topik per pesan dari daftar kategorinya, misalnya
  `INTERNAL_AUDIT/bribery`. Halaman Reporting menghitung satu topik per percakapan, dipisah WhatsApp dan email.
  Daftarnya diubah di Category routing. Percakapan sebelum versi ini tidak punya topik.
- **Penyiapan otomatis** (`rules/report-setup.ts`): saat API pertama kali jalan dengan versi ini, deskripsi HR dan
  Internal Audit, contoh, serta tiga pertanyaan diterbitkan sebagai versi policy baru oleh `system`. Sekali saja
  (penanda di `app_settings`), hanya bila `INTERNAL_AUDIT` aktif, bisa di-rollback, dan masuk juga ke draft yang
  sedang terbuka. Bila gagal, policy yang berjalan tidak berubah dan dicoba lagi saat start berikutnya.

## 5. Catatan / di luar cakupan
- Pembatasan dashboard per departemen: percakapan HR (termasuk laporan pelanggaran) terlihat oleh
  user departemen HR. Bila laporan menyangkut orang HR, mereka bisa melihatnya. Perlu keputusan user
  terpisah (mis. hanya SUPER_ADMIN atau peran khusus).
- Setelah deploy: isi PIC `HR_MISCONDUCT` di Settings, dan publish ulang policy dari dashboard.

## 6. Status

| Langkah | Status | Catatan |
|---|---|---|
| Spesifikasi | selesai (2026-12-11) | |
| Implementasi (agent) | selesai (2026-12-11) | Flag `misconduct_report`; dipaksa HR di `ClassifierService.settle` (+ cadangan di orchestrator, router, simulator); desk `HR_MISCONDUCT` → fallback `HR` (`no_active_pic_in_misconduct_desk`); matter menyimpan key, relay susulan ke PIC sama; balasan model (`buildMisconductReply`) diperiksa `misconductReplyProblems` (nomor/email/link, nama, departemen, sanksi, waktu, vonis, cut-off, wajib kata "rahasia") → teks baku `response_policy.misconduct_report`; subjek "[Laporan pelanggaran – rahasia]"; tujuan PIC "Laporan pelanggaran (HRD)" di Settings; label UI; contoh usang HR diperbaiki. |
| Keputusan PM saat review | 2026-12-11 | Forward laporan pelanggaran **tanpa CC/BCC global** dari Settings (termasuk susulan, resend, sweeper, fallback HR); forward lain tidak berubah. Keputusan agent lain diterima (laporan tetap HR saat confidence rendah + review; balasan tidak menyebut departemen; tanpa excerpt knowledge). |
| Review PM | **lulus** (2026-12-11) | Test API 1761, web 195, worker 19; tsc api/web/worker; vite build; `check-ui.sh` bersih. Playground (model asli, PIC `.test` sementara, dihapus): 2 contoh user + 5 laporan → HR / `HR_MISCONDUCT`, balasan peduli + "rahasia", tanpa nama/kontak; susulan di-relay diam; laporan bahasa Inggris benar; sopir kasar tetap SALES; bank verifikasi tetap `employee_inquiry` teks baku; tanya cuti tetap HR biasa + kontak; tanpa PIC pelanggaran → fallback PIC HR. |
| Commit | selesai, push 2026-12-11 | Setelah deploy: isi PIC "Laporan pelanggaran (HRD)" di Settings, publish ulang policy ("Ambil dari berkas aturan"). |
| Perubahan user (2026-12-11) | selesai, push 2026-12-11 | "AI tidak perlu meminta tambahan data. Cukup ikut prihatin dan serahkan ke tim." Prompt melarang meminta detail/bukti/identitas dan bertanya; cek baru `asks_for_more_information` (id/en/zh + tanda tanya) → teks baku; teks baku tanpa ajakan menambah detail. Review PM: test API 1781, web 195, worker 19, tsc, vite build, `check-ui.sh` bersih; Playground (model asli) 6 laporan id/en/zh: balasan hanya terima kasih + prihatin + diteruskan rahasia, tanpa permintaan data. Perlu publish ulang policy agar teks baku baru aktif. |
| Perubahan user 2 (2026-12-11) | selesai, push 2026-12-11 | User memberi kata-kata balasan + "kepedulian yang tidak berlebihan dan natural". Teks baku id: "Terima kasih sudah mempercayakan laporan ini kepada kami. Laporan Anda sudah kami terima dan akan ditangani, dan tim terkait akan menghubungi Anda untuk informasi lebih lanjut." (+ en/zh). Prompt: ikuti teks itu, 2–3 kalimat, maksimal satu kalimat kepedulian. Cek: kata "rahasia" tidak wajib lagi; "tim terkait akan menghubungi Anda" diizinkan; baru `overdone_empathy` dan `too_long`. Review PM: test API 1792, web 195, worker 19, tsc, vite build, `check-ui.sh` bersih; Playground (model asli) 6 laporan id/en/zh mengikuti kata-kata user, kepedulian satu kalimat ringan atau tanpa. Perlu publish ulang policy. |
