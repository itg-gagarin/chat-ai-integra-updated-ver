# Percakapan OTHERS diperjelas, bukan dipecah (rencana kerja)

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: agent. Dibuat: 2026-10-30.
Tugas PM: memantau dan meninjau, bukan mengeksekusi.

## 1. Kasus (produksi, 2026-10-30, screenshot user)

1. 10:09 customer mengirim 3 video tanpa caption → OTHERS (file tanpa caption). Bot membalas "Terima kasih, berkas
   Anda sudah kami terima. Mohon sampaikan secara singkat kebutuhan Anda…", forward ke General PIC **SENT**.
2. `turnSession` (`apps/api/src/channels/conversation-rules.ts:222-237`) mencatat handover → status **HANDED_OVER**,
   matter `{category: OTHERS}` (balasan OTHERS tanpa kontak PIC, jadi bukan CONTACT_SENT).
3. 10:19 customer menjelaskan: "Jika Anda berencana membeli rel geser dan engsel… hubungi pabrik kami" → SUPPLIER.
4. `isNewMatter` (`apps/api/src/orchestrator/orchestrator.service.ts:466-477`): matter OTHERS ≠ SUPPLIER, status
   HANDED_OVER, pesan baru bukan OTHERS/low → **topik baru** → `startNewMatter` memindahkan pesan ke percakapan baru
   dan **menutup** percakapan OTHERS.

Hasil di dashboard: dua percakapan (OTHERS · Closed · Needs review, dan SUPPLIER · Contact sent). User: seharusnya
satu percakapan — customer tidak ganti topik, ia menjawab permintaan bot.

**Akar masalah:** aturan ganti topik memperlakukan matter OTHERS sebagai urusan sungguhan, padahal OTHERS berarti
urusannya belum diketahui. Pengecualian OTHERS sekarang hanya untuk pesan baru, tidak untuk matter yang dipegang.

## 2. Keputusan user (2026-10-30)
- Percakapan OTHERS yang kemudian jelas kategorinya **tetap satu percakapan** dan labelnya diperjelas.
- **Lampiran sebelumnya ikut dikirim ke PIC kategori baru** (poin 3 usulan PM).
- Aturan dipisah tetap berlaku untuk dua urusan sungguhan (mis. SALES → SUPPLIER); itu tidak diubah di sini.

## 3. Spesifikasi

### 3.1 Aturan "diperjelas" (refine)
- **Matter OTHERS tidak pernah memicu pisah percakapan.** Di `isNewMatter`: bila kategori matter sekarang OTHERS →
  `false`, untuk alasan OTHERS apa pun (file tanpa caption, greeting, tidak bisa ditempatkan, di luar lini produk,
  spam, otomatis).
- Bila percakapan HANDED_OVER dengan matter OTHERS dan pesan baru punya kategori bisnis yang jelas (bukan OTHERS,
  confidence bukan low): pesan **tidak** di-relay diam-diam ke PIC matter OTHERS. Pesan diproses seperti pesan
  pertama kategori itu (jalur single-shot biasa, atau intake bila SALES dan intake aktif): dibalas, di-forward ke
  desk/PIC kategori baru, lalu status dan matter percakapan **diganti** ke kategori baru (status mengikuti hasil:
  INTAKE / HANDED_OVER / CONTACT_SENT).
- Bila pesan baru masih OTHERS atau low: perilaku sekarang (relay ke PIC matter OTHERS, label dari percakapan).
- Percakapan AI_ACTIVE dan INTAKE tidak berubah. TAKEN_OVER dan jendela tenang CONTACT_SENT tidak berubah (catat:
  matter OTHERS di CONTACT_SENT tetap diam — di luar cakupan, lihat §5).
- Catat event log terstruktur `conversation_refined` (`logEvent`): conversation_id, from (OTHERS + others_reason),
  to (kategori baru), inbound_message_id.
- Aturan ditaruh di modul aturan bersama (`conversation-rules.ts` / orchestrator) sehingga **Playground simulasi**
  berperilaku sama; perbarui test kesetaraan (`conversation-rules.equivalence.spec.ts`).

### 3.2 Lampiran sebelumnya ikut ke PIC baru
- Saat percakapan diperjelas, forward ke PIC kategori baru menyertakan lampiran dari pesan customer **sebelumnya di
  percakapan yang sama** yang berkategori OTHERS dan punya `media_url` (mis. video/gambar/dokumen tanpa caption),
  ditambah lampiran pesan sekarang bila ada.
- `PicForwardingService` sekarang hanya mendukung satu lampiran (`attachment`, `attachments: [file]`). Perluas ke
  beberapa lampiran dengan aturan unduhan yang sama (`apps/api/src/pic/media-download.ts`: allowlist host, token
  hanya ke host gateway, redirect maks 3, batas per file). Total email dibatasi di bawah 25 MB Gmail (setelah base64);
  file yang tidak muat atau gagal diunduh tidak dilampirkan tetapi **ditautkan** di badan email (nama/jenis + link
  `media_url`), dengan catatan singkat. Urutan: sesuai waktu pesan.
- Badan email menyebut bahwa lampiran dikirim sebelumnya tanpa keterangan dan kini diperjelas (mis. "Dikirim
  sebelumnya tanpa keterangan: 3 video").
- Idempotency forward tetap: retry tidak mengirim email kedua.
- Forward biasa (bukan refine) tidak berubah perilakunya.

### 3.3 Laporan
- Kategori percakapan sudah diambil dari `conversation_state.matter.category` (`apps/api/src/reporting/conversation-facts.sql.ts`),
  jadi setelah refine percakapan terhitung SUPPLIER.
- **Pesan pembuka** (`first_message`, dipakai untuk `needs_review` dan `others_reason`): untuk percakapan yang
  kategorinya **bukan OTHERS**, pembuka = pesan pertama yang kategorinya bukan OTHERS (selain sapaan, pesan OTHERS
  lain juga dilewati). Percakapan OTHERS tetap memakai aturan sekarang. Kasus §1 jadi SUPPLIER tanpa "Needs review".
- Pastikan daftar Conversations memakai label yang sama (kategori matter) — cek dan sesuaikan bila berbeda.

### 3.4 Dashboard
- Di thread, pesan customer yang memicu refine menampilkan penanda kecil, mis. "Clarified: OTHERS → SUPPLIER",
  mengikuti skill `.claude/skills/intec-ui` (teks Inggris, terang + gelap). Data dari event/kolom yang sudah ada atau
  field baru di respons thread bila perlu.

### 3.5 Test
- `isNewMatter`: matter OTHERS + pesan SUPPLIER/SALES/HR/… → bukan new matter; matter SALES + SUPPLIER → tetap new
  matter (regresi); matter OTHERS + OTHERS/low → relay seperti sekarang.
- Orchestrator: HANDED_OVER/OTHERS + SUPPLIER jelas → plan single-shot dengan forward ke PIC SUPPLIER dan balasan;
  SALES jelas → intake bila aktif.
- Channel `complete`: tidak memanggil `startNewMatter`; matter/status diganti; event `conversation_refined`.
- Forward: beberapa lampiran; batas total; file kebesaran/gagal → tautan; host di luar allowlist → tautan tanpa
  unduh; idempotency.
- Reporting: kasus §1 terhitung SUPPLIER, tidak needs_review; percakapan OTHERS murni tidak berubah.
- Playground simulasi: kasus §1 menghasilkan satu percakapan (test kesetaraan).
- Semua test lama lulus.

## 4. Kriteria selesai
- Test API + worker + web lulus; `tsc` api/web/worker bersih; `vite build`; `check-ui.sh` bersih.
- Diuji lokal **tanpa WhatsApp/email sungguhan** (mailer dan gateway di-mock / testing mode); unduhan media di-mock.
- `apps/api/src/channels/channels.controller.ts` (console.log debug user) dan `ui-reference/` tidak disentuh; tidak
  commit.

## 5. Di luar cakupan (dicatat)
- Jendela tenang CONTACT_SENT tidak mengklasifikasi pesan (termasuk matter OTHERS di CONTACT_SENT).
- Bug retry setelah pindah percakapan (claim mencari dengan `conversation_id` lama → NotFound).
- Percakapan yang sudah terpecah sebelum perbaikan tidak digabung otomatis.

## 6. Status

| Langkah | Status | Catatan |
|---|---|---|
| Spesifikasi | selesai (2026-10-30) | |
| Implementasi (agent) | selesai (2026-10-30) | `changesMatter` (matter OTHERS tidak pernah pisah) + `clarifiesMatter` / `clarifiedReason` / `refinementRecord` di `conversation-rules.ts`; orchestrator lewat jalur pesan pertama (single-shot atau intake baru); `complete` tidak memanggil `startNewMatter`, ganti matter/status, event `conversation_refined`; forward multi-lampiran (≤ 25 MB, ≤ 10 file); laporan + daftar memakai kategori matter, pembuka = pesan pertama berkategori nyata; penanda `ClarifiedMarker` di inbox + Playground. Tanpa migrasi (`conversation_state.refined`). |
| Keputusan PM saat review | 2026-10-30 | (1) File dari host di luar allowlist **tidak ditautkan** di email, hanya catatan "file tidak tersedia, minta ulang ke pengirim" (sama dengan jalur satu lampiran); termasuk redirect ke host lain. (2) Aturan pesan pembuka berlaku global untuk percakapan non-OTHERS: percakapan yang dibuka pesan "unclear" lalu jelas kategorinya tidak lagi "Needs review" — diterima. (3) Bila diperjelas menjadi SALES dengan intake, lampiran ikut saat intake diserahkan — diterima. |
| Review PM | **lulus** (2026-10-30) | Aturan dibaca langsung (`changesMatter`, `clarifiesMatter`). Dijalankan ulang: test API 1378, web 143, worker 19; tsc API/web/worker; vite build; `check-ui.sh` bersih. Browser: penanda "Clarified: OTHERS → SUPPLIER" tampil di baris kategori (data uji sementara, sudah dihapus). `channels.controller.ts` hanya berisi console.log user. |
| Uji skenario PM | **lulus** (2026-10-30) | 9 skenario lewat Playground simulation API (classifier + model asli, tanpa tulis DB percakapan, tanpa kirim). Email `.test` sementara di PIC lokal agar forward berstatus SENT, lalu dikembalikan. S1 video→SUPPLIER: satu percakapan, CONTACT_SENT/SUPPLIER, refined OTHERS→SUPPLIER, forward Budi Purchasing. S2 video→SALES: INTAKE, refined. S3 video→JOB: CONTACT_SENT/JOB, refined. S4 "ok makasih": relay OTHERS, tidak refine. S5 teks tak jelas→SUPPLIER: satu percakapan (unclear tidak di-forward, jadi tidak perlu refine). S6 regresi SALES→SUPPLIER: tetap pisah. S7 follow-up SALES: relay. S8 sapaan→SUPPLIER: normal. S9 OTHERS di CONTACT_SENT: diam (di luar cakupan, celah jendela tenang). Catatan: bila PIC kategori baru tidak punya email (UNROUTED), percakapan tetap OTHERS sampai forward berhasil — sesuai desain. |
| Commit | selesai (`b955143`) | Push memicu deploy produksi. Belum teruji di produksi: email forward multi-lampiran ke PIC sungguhan. |
