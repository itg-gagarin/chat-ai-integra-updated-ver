# Label manual untuk memperbaiki klasifikasi (rencana kerja)

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: agent. Dibuat: 2026-11-04.
Tugas PM: memantau dan meninjau, bukan mengeksekusi. **Status: disetujui user (2026-11-04), Tahap A–D selesai, di-push 2026-11-05.**

## 1. Latar belakang

Label kategori dari classifier kadang salah. User ingin admin bisa melabel ulang secara manual supaya AI "lebih paham"
ke depannya.

Catatan penting: classifier memakai Claude lewat API dan **tidak di-fine-tune**. "Belajar" di sini berarti sistem
memakai koreksi manusia sebagai (a) contoh di prompt classifier untuk pesan serupa, (b) set evaluasi untuk mengukur
policy, dan (c) bahan usulan perbaikan `rule/categories.yaml`. Sekarang contoh di prompt hanya dari
`rule/categories.yaml` (`apps/api/src/classifier/classifier.service.ts:605-630`), ditulis tangan.

Fakta teknis: `message_categorizations.label_source` saat ini `classifier | conversation` (migrasi 018). pgvector
sudah terpasang (migrasi 001); embedding lewat `LlmService.embed` / `rag/embedding.service.ts` (OpenRouter).

## 2. Keputusan user (2026-11-04)

| Topik | Keputusan |
|---|---|
| Efek ganti label | **Label saja**: label pesan dan laporan berubah. Tidak ada forward ulang, tidak mengubah routing/matter/status percakapan. |
| Hak akses | Melabel dan membatalkan: semua peran kecuali Viewer, hanya pada percakapan yang boleh dilihatnya (2026-12-29; sebelumnya super admin saja). **Super admin saja**: menyetujui, menjalankan evaluasi, menerapkan usulan, mengubah koreksi yang sudah disetujui, dan memindahkan laporan rahasia ke departemen lain. |
| Pemakaian sebagai contoh | **Setelah disetujui**: koreksi masuk antrean; hanya koreksi berstatus disetujui yang dipakai di prompt classifier. |
| Cakupan | **Keempat lapis**: (1) label manual, (2) contoh dari koreksi, (3) set evaluasi, (4) usulan aturan. |

## 3. Spesifikasi

Dikerjakan bertahap; PM meninjau tiap tahap sebelum tahap berikutnya.

### Tahap A — Label manual (lapis 1)

**Data**
- Migrasi 023:
  - `message_categorizations.label_source` menerima `manual`.
  - Tabel baru `label_corrections`: `id`, `inbound_message_id`, `conversation_id`, `message_text` (teks pesan/burst
    yang diklasifikasi, sudah disamarkan, lihat §3.5), `language`, `ai_category`, `ai_others_reason`,
    `ai_product_category`, `ai_confidence`, `human_category`, `human_others_reason`, `human_product_category`,
    `note` (opsional, ≤ 500), `status` (`pending` | `approved` | `rejected` | `disabled`), `created_by`,
    `created_at`, `reviewed_by`, `reviewed_at`, `embedding vector` (null sampai disetujui), `superseded_by`.
  - Satu koreksi aktif per pesan: koreksi baru atas pesan yang sama menggantikan yang lama (`superseded_by`).
- Label AI asli **tidak ditimpa tanpa jejak**: nilai AI disimpan di `label_corrections`; `message_categorizations`
  diperbarui ke label manusia dengan `label_source = 'manual'`. Membatalkan koreksi mengembalikan label AI.

**API**
- `POST /api/v1/channels/conversations/:id/messages/:messageId/label` (SUPER_ADMIN): kategori, `others_reason` bila
  OTHERS, grup produk bila SALES (opsional), catatan. Validasi: kategori dari `MESSAGE_CATEGORIES`, alasan OTHERS dari
  daftar yang ada, grup produk dari policy aktif.
- `DELETE …/label` (SUPER_ADMIN): batalkan koreksi aktif, label AI kembali.
- Thread API mengembalikan untuk tiap pesan: label sekarang, `label_source`, dan bila manual: label AI asli, siapa,
  kapan, status persetujuan.
- **Jangan** mengubah `apps/api/src/channels/channels.controller.ts` (berisi log webhook milik user); tempatkan
  endpoint di controller lain / baru.

**Efek**
- Tidak ada forward, balasan, atau perubahan matter/status/routing (keputusan "label saja").
- Laporan dan daftar Conversations: kategori percakapan = label manual terbaru di percakapan itu bila ada; bila tidak,
  aturan sekarang (`apps/api/src/reporting/conversation-facts.sql.ts`). Pesan pembuka untuk `needs_review` /
  `others_reason` memakai label manual bila ada. Pesan berlabel manual tidak lagi "Needs review".

**Dashboard (skill `.claude/skills/intec-ui`)**
- Di thread, kategori pesan customer (anchor burst) bisa diklik oleh SUPER_ADMIN → dialog "Correct label":
  kategori, alasan OTHERS (bila OTHERS), grup produk (bila SALES), catatan. Peran lain: tidak ada tombol.
- Pesan berlabel manual menampilkan penanda "Labelled by <admin>" dan label AI asli (mis. "AI said OTHERS/unclear").
- Daftar Conversations: filter "Manually labelled".

### Tahap B — Contoh dari koreksi (lapis 2)

**Antrean persetujuan**
- Halaman baru (mis. menu Assistant → "Label corrections", SUPER_ADMIN): daftar koreksi `pending` dengan teks pesan,
  label AI → label manusia, catatan, siapa; aksi **Approve**, **Reject**, dan untuk yang sudah disetujui **Disable**.
- Saat disetujui: hitung embedding teks (sekali), simpan di `label_corrections.embedding`.

**Pemakaian di classifier**
- Setiap klasifikasi: embed teks pesan (satu panggilan embedding), ambil maksimal `k` koreksi `approved` paling mirip
  (cosine, ambang kemiripan minimum), lalu sisipkan ke prompt classifier sebagai bagian terpisah, mis.
  "Messages staff have labelled (closest to this one):" dengan `[bahasa] "teks" -> KATEGORI (alasan/catatan)`.
- Konfigurasi di policy (`rule/routing.yaml` atau `categories.yaml`), dengan default di kode:
  `labelled_examples: { enabled: true, max_examples: 5, min_similarity: 0.8 }` (angka final dikalibrasi agent dan
  dilaporkan).
- Gagal embed / gagal query → klasifikasi tetap jalan tanpa contoh (log `labelled_examples_unavailable`), tidak
  menggagalkan pesan.
- Contoh tidak boleh menimpa aturan keras yang sudah ada (mis. CV → JOB, deteksi media tanpa caption); prompt
  menyatakan contoh sebagai referensi.
- Playground (simulasi dan preview) memakai mekanisme yang sama.
- Embedding tercatat jumlah dan latensinya (purpose baru, mis. `label_example_lookup`, bila provider embedding tidak
  memberi token, catat panggilan saja); prompt classifier membesar beberapa ratus token — dilaporkan.

### Tahap C — Set evaluasi (lapis 3)

- Halaman "Label corrections" → tab **Evaluation** (SUPER_ADMIN): tombol "Run evaluation" menjalankan classifier
  dengan policy aktif (atau draft policy yang dipilih) terhadap semua koreksi `approved`, sebagai pekerjaan latar
  belakang (worker), tanpa menulis ke percakapan dan tanpa mengirim apa pun.
- Saat mengevaluasi satu koreksi, **koreksi itu sendiri dikecualikan** dari contoh (leave-one-out) supaya hasilnya
  jujur.
- Hasil disimpan (tabel `label_evaluations` + hasil per koreksi): akurasi total, akurasi per kategori, matriks
  kebingungan (pasangan yang paling sering tertukar), daftar yang masih salah. Bandingkan dengan run sebelumnya.
- Biaya: satu panggilan classifier per koreksi per run; tampilkan perkiraan jumlah panggilan sebelum dijalankan,
  batasi run bersamaan menjadi satu. Tercatat di Model usage (purpose mis. `label_evaluation`).

### Tahap D — Usulan aturan (lapis 4)

- Tab **Suggestions**: kelompokkan koreksi `approved` per pasangan (label AI → label manusia); untuk pasangan yang
  berulang (≥ N, default 3), tampilkan usulan contoh untuk `categories.yaml` (definitions[*].examples atau
  discriminators) berisi teks contoh (disamarkan), bahasa, kategori, dan alasan singkat. Alasan boleh dibuat model
  (purpose mis. `label_suggestion`), dengan validasi panjang.
- Aksi SUPER_ADMIN: **Add to draft policy** — menambahkan contoh ke draft policy kategori lewat mekanisme draft yang
  ada (bukan langsung live); publish tetap lewat alur publish dashboard yang sudah ada. **Dismiss** menyembunyikan
  usulan.
- Tidak mengubah file `rule/*.yaml` di server; perubahan hidup sebagai versi policy di DB seperti editor lain.

### 3.5 Privasi
- Teks yang disimpan di `label_corrections` dan yang disisipkan ke prompt: nomor telepon, email, dan URL disamarkan
  (mis. `[phone]`, `[email]`, `[link]`). Nama orang tidak wajib disamarkan di tahap ini (catat bila diusulkan).
- Hanya SUPER_ADMIN yang melihat halaman koreksi.

### 3.6 Test
- A: endpoint label (validasi, hanya SUPER_ADMIN, service token ditolak), batal koreksi, laporan/daftar memakai label
  manual, label AI tersimpan, tidak ada forward/perubahan status.
- B: approve → embedding tersimpan; pencarian contoh (ambang, `k`, hanya `approved`, bukan `disabled/rejected`);
  prompt memuat contoh; gagal embed → tetap klasifikasi; Playground sama.
- C: leave-one-out; metrik dan matriks kebingungan; satu run bersamaan; tidak ada tulis ke percakapan/pengiriman.
- D: pengelompokan, ambang N, "Add to draft" menulis ke draft (bukan live).
- Semua test lama lulus; `tsc` api/web/worker; `vite build`; `check-ui.sh`.

## 4. Kriteria selesai (per tahap)
- Test + build lulus; dicek PM di browser (perlu login user) dan lewat Playground simulation.
- Tidak ada WhatsApp/email sungguhan; `channels.controller.ts` tidak disentuh; tidak commit tanpa izin user.

## 5. Catatan deploy
- Migrasi 023 berjalan otomatis di `make build-prod`.
- Tahap B menambah satu panggilan embedding per pesan masuk (OpenRouter) dan beberapa ratus token prompt classifier
  saat ada contoh yang cocok.
- Koreksi pertama baru berpengaruh setelah disetujui; tanpa koreksi `approved`, classifier berperilaku seperti
  sekarang.

## 6. Status

| Langkah | Status | Catatan |
|---|---|---|
| Spesifikasi | selesai (2026-11-04) | |
| Review user | disetujui (2026-11-04) | "ya kerjakan" |
| Tahap A (agent) | selesai (2026-11-04) | Migrasi 023 (`label_corrections`, `label_source='manual'`); modul `apps/api/src/labels/` (controller terpisah, SUPER_ADMIN); `text-mask.ts`; dialog "Correct label", penanda "Labelled by … · AI said …", filter "Manually labelled". Penyimpangan diterima PM: batal = `POST …/label/undo` (API hanya GET/POST, `http-methods.spec.ts`); filter lewat `GET manually-labelled-conversations` (agar `channels.controller.ts` tidak disentuh). Retry job tidak menimpa label manual (`KEEP_MANUAL_LABEL`). |
| Keputusan PM saat review A | 2026-11-04 | "Label manual terbaru selalu menang" ditolak (relabel "ok terima kasih" → OTHERS membuat percakapan SALES jadi OTHERS). Aturan baru di `reporting/conversation-category.sql.ts`, dipakai laporan + daftar: bila ada label manual, matter diabaikan; kategori = kategori bisnis terbaru dari label sekarang, lalu SALES bila INTAKE, lalu OTHERS. Tanpa label manual: aturan lama. |
| Review PM Tahap A | **lulus** (2026-11-04) | Dijalankan ulang: test API 1499 (+14 integrasi Postgres, dijalankan agent), web 158, worker 19; tsc api/web/worker; vite build; `check-ui.sh` bersih. Browser (data lokal, lalu dihapus): label → SUPPLIER, penanda + toast "Nothing was sent", daftar SUPPLIER tanpa Needs review, filter Manually labelled, undo mengembalikan label AI persis (dicek di DB), routing key tetap. Perbaikan UI setelah cek: alasan AI ditampilkan sebagai teks ("File with no caption"), dialog dibuka ulang terisi label + catatan. |
| Tahap B (agent) | selesai (2026-11-04) | Migrasi 024 (`embedding_model`, `reviewed_by_email`, `message_categorizations.labelled_examples`); halaman "Label corrections" (SUPER_ADMIN; Approve/Reject/Disable/Re-enable, GET/POST); lookup di `ClassifierService` (sama untuk pipeline + Playground + draft simulator); blok contoh berpembatas, teks ≤ 500 / catatan ≤ 200; tanpa koreksi usable tidak ada panggilan embedding; gagal → tanpa contoh (`labelled_examples_unavailable`); purpose `label_example_lookup` + `label_example_index`; "Used n labelled examples" di thread + Playground. Config `categories.labelled_examples {enabled: true, max_examples: 5, min_similarity: 0.6}`: 0.8 terlalu ketat untuk `text-embedding-3-small` (parafrase 0.70–0.90, topik lain ≤ 0.52). Approve gagal embed → tetap pending (503). |
| Review PM Tahap B | **lulus** (2026-11-04) | Dijalankan ulang: test API 1546 (+ spec `labels` di container 123), web 168, worker 19; tsc api/web/worker; vite build; `check-ui.sh` bersih. Browser: approve → embedding + model tersimpan, tab status, disable. Playground (classifier + embedding asli, data uji dihapus): "saya dari PT Maju Jaya, ingin mengajak kerjasama" SUPPLIER medium → OTHERS/unclear setelah satu koreksi disetujui (kemiripan 0.89); kalimat yang kurang mirip (di bawah 0.6) dan pembeli pintu jati tidak berubah; pembeli kayu log tetap OTHERS/out_of_scope (tidak ikut contoh penjual). Catatan: "bug tab" yang dilaporkan PM ternyata screenshot pane yang belum digambar ulang; perbaikan agent (Back/Forward, loading) tetap diterima. |
| Tahap C (agent) | selesai (2026-11-04) | Migrasi 025 (`label_evaluations`, `label_evaluation_results`, satu run aktif dijaga index unik); tab Evaluation di Label corrections (SUPER_ADMIN, `/api/v1/label-evaluations`); berjalan di proses API (bukan worker: classifier, policy, draft, cache ada di API; satu proses API di produksi), run aktif ditandai `interrupted` saat boot, concurrency 3, retry 1x, cancel; leave-one-out lewat `exclude_example_ids`; cap 500; policy live atau draft; opsi bandingkan tanpa contoh; teks kosong / hanya penanda file = not evaluable; purpose `label_evaluation` + `label_evaluation_lookup`; perkiraan = jumlah panggilan + token rata-rata (tanpa angka uang). |
| Review PM Tahap C | **lulus** (2026-11-04) | Test API 1574, web 176, worker 19; tsc; vite build; `check-ui.sh` bersih. Run nyata kecil (6 koreksi uji, dihapus): estimasi 10 panggilan classifier benar, progres 12/12 ±20 dtk, akurasi 60% (dengan = tanpa contoh), leave-one-out benar (contoh = koreksi kembarannya 0.76, bukan dirinya), `[image]` not evaluable, matriks OTHERS→SUPPLIER ×2. Temuan: satu contoh berkemiripan 0.76 tidak cukup membalik jawaban (di Tahap B, 0.89 membalik) → contoh adalah petunjuk lunak; pola berulang perlu aturan (Tahap D). Perbaikan teks: mode tanpa contoh menampilkan "Examples switched off for this run". Tema gelap tidak dicek visual (screenshot pane tidak ter-refresh). |
| Tahap D (agent) | selesai (2026-11-04) | Migrasi 026 (`label_suggestions`); tab Suggestions (SUPER_ADMIN, `/api/v1/label-suggestions`: list, wording, preview, add, dismiss). Kelompok = pasangan AI → manusia dari koreksi approved + aktif, pasangan setuju dikecualikan, ambang `categories.labelled_examples.suggest_after` (default 3, 2–20). Maks 3 teks, terbaru dulu, lewati duplikat / kemiripan > 0.95. Wording hanya saat diklik (purpose `label_suggestion`), satu kalimat ≤ 200, divalidasi, cadangan template dari catatan staf. Add → `createDraft` / `saveDraft` (jalur editor Category routing, validasi penuh, audit), tidak pernah publish; dedup teks; preview tidak menulis. Semua teks bisa diedit; peringatan "masuk ke prompt, nama tidak disamarkan". |
| Review PM Tahap D | **lulus** (2026-11-04) | Test API 1602, web 183, worker 19; tsc; vite build; `check-ui.sh` bersih; `rule/` hanya `suggest_after: 3`. Uji browser (data lokal, dihapus): 3 koreksi "ajakan kerjasama" SUPPLIER → OTHERS/unclear → usulan muncul; Draft wording (model asli, 1 panggilan) memberi satu kalimat wajar; preview menyebut "new draft from live v29", 3 contoh di definisi OTHERS + discriminator SUPPLIER vs OTHERS, dan tidak menulis apa pun; Add → v30 DRAFT berisi contoh, v29 tetap PUBLISHED, audit CREATE_DRAFT + SAVE_DRAFT, usulan "Added to draft v30". Draft v30 + audit-nya dihapus lagi (lokal). |
| Review PM per tahap | belum | |
| Commit | Tahap A: `502d165`, Tahap B: `6af1749`, Tahap C: `551e7ca`, Tahap D: `cbbf397` (push 2026-11-05) | Push ke main = deploy produksi. |
