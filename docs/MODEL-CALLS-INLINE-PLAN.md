# Model calls di thread percakapan (rencana kerja)

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: agent. Dibuat: 2026-10-29.
Tugas PM: memantau dan meninjau, bukan mengeksekusi.

## 1. Masalah (screenshot user, produksi 2026-10-29)

Bagian "Model calls" (`apps/web/src/pages/inbox/model-calls.tsx`, dipasang di `context-panel.tsx`) menumpuk di panel
kanan: daftar panjang per pesan, dan baris model/token terpotong ("claude-haiku-4-5-20251001 · 9,689 in · …").
User ingin rinciannya **langsung di tampilan pesan**: saat pesan di-hover muncul tombol toggle untuk melihat detail
pemakaian token pesan itu.

## 2. Fakta data

- `llm_calls.inbound_message_id` = `conversation_messages.id` baris INBOUND (customer) yang diproses
  (`ChannelMessageService.accept`). Panggilan untuk satu pesan berbagi `correlation_id`.
- Burst yang digabung: panggilan tercatat di pesan yang diproses job (pesan anchor), bukan di setiap pesan burst.
- Endpoint `GET /api/v1/observability/conversations/:id/model-calls` sudah mengelompokkan per correlation id
  (`groups`) dan memberi `totals`.

## 3. Spesifikasi

### 3.1 Penempatan
- Toggle menempel di **bubble pesan customer** yang memicu panggilan (cocokkan `group.inbound_message_id` dengan id
  pesan di thread). Hanya pesan yang punya panggilan model yang mendapat toggle.
- Grup tanpa `inbound_message_id` atau yang pesannya tidak ada di thread (mis. sweep intake, pesan pindah
  percakapan): tempel ke pesan customer terdekat **sebelum** waktu panggilan pertama grup; bila tidak ada, ke pesan
  pertama. Jangan dibuang diam-diam.
- Letakkan di baris meta di bawah bubble customer (baris yang sekarang berisi kategori · PIC · "Details"), supaya
  tidak menambah tinggi baris saat tertutup.

### 3.2 Toggle
- Tombol kecil (ikon + ringkasan singkat, mis. "4 calls · 17.5k tokens"), **muncul saat pesan di-hover atau saat
  fokus keyboard di dalam pesan** (`group-hover` / `group-focus-within`). Pada perangkat tanpa hover
  (`@media (hover: none)`) tombol selalu terlihat. Saat terbuka, tombol tetap terlihat walau kursor pergi.
- `aria-expanded`, `aria-controls`, label yang jelas ("Show model usage for this message"). Bukan elemen yang
  hanya muncul lewat CSS tanpa bisa difokus.
- Status gagal: bila ada panggilan `error` di grup, tombol menampilkan penanda (warna/ikon danger sesuai token)
  dan tetap mengikuti aturan muncul-saat-hover; boleh selalu terlihat bila ada error (pilih yang lebih jelas, catat
  di laporan).

### 3.3 Panel detail (inline, di bawah bubble)
- Terbuka di bawah baris meta, selebar kolom pesan customer (tidak melebar ke seluruh thread), tanpa scroll
  horizontal di 390 px.
- Isi per panggilan: purpose (label manusia yang sudah ada, mis. "Category", "Product", "Intake answers",
  "Reply"), model (nama lengkap, boleh dipendekkan dengan menghapus sufiks tanggal `-YYYYMMDD` dan full name di
  `title`), token in / out / cache read, latensi, jam, status (error ditampilkan ringkas, pesan lengkap di `title`).
- Baris total: jumlah panggilan, total in/out/cache, total latensi.
- **Tidak ada teks terpotong** untuk angka token/latensi; gunakan tata letak yang membungkus (grid/definition
  list) atau tabel kecil dengan angka `tabular-nums` rata kanan.
- Beberapa panel boleh terbuka bersamaan; status buka/tutup tidak perlu disimpan.

### 3.4 Panel kanan
- Hapus daftar "Model calls" dari `context-panel.tsx`. Ganti dengan satu baris ringkas total percakapan
  (mis. "Model usage · 17 calls · 73,751 in · 1,249 out", plus jumlah gagal bila ada) tanpa daftar.
- Data diambil sekali per percakapan (satu request ke endpoint yang ada), dibagi ke thread dan panel; muat ulang
  saat thread di-refresh (tombol refresh yang ada) dan saat pesan baru masuk bila thread sudah me-refresh sendiri.

### 3.5 Lain-lain
- Ikuti skill `.claude/skills/intec-ui` (token, komponen `apps/web/src/ui/*`, terang + gelap, teks Inggris).
- Bila endpoint perlu diubah (mis. menambah field), boleh, dengan test.
- Pertahankan helper `pages/model-usage.ts`; perbarui `.claude/skills/intec-ui/references/components.md` bila
  komponen dipindah/diganti.

### 3.6 Test
- Pemetaan grup → pesan: cocok by id, grup tanpa id → pesan customer sebelumnya, tanpa pesan sebelumnya → pesan
  pertama, burst (hanya anchor).
- Ringkasan tombol (jumlah panggilan, token disingkat 17.5k), pemendekan nama model.
- Semua test lama lulus.

## 4. Kriteria selesai
- Test web + API (bila diubah) lulus; `tsc` web bersih; `vite build` lulus; `check-ui.sh` bersih.
- Dicek di browser: hover memunculkan tombol, klik membuka panel, tidak ada teks terpotong, terang + gelap, lebar
  390 px tanpa scroll halaman ke samping. Data uji dibuat sementara di `llm_calls` lokal lalu dihapus.
- `apps/api/src/channels/channels.controller.ts` (console.log debug user) dan `ui-reference/` tidak disentuh;
  tidak commit.

## 5. Status

| Langkah | Status | Catatan |
|---|---|---|
| Spesifikasi | selesai (2026-10-29) | |
| Implementasi (agent) | selesai (2026-10-29) | `placeModelCalls` / `callTotals` / `callSummary` / `shortModelName` di `pages/model-usage.ts`; toggle + panel di `inbox/model-calls.tsx`; satu request bersama (`useConversationModelCalls`) di `inbox.tsx`; panel kanan jadi satu baris total. Pilihan: toggle dengan panggilan gagal selalu terlihat (merah); total latensi = jumlah latensi. Endpoint tidak diubah. |
| Review PM | **lulus** (2026-10-29) | Dijalankan ulang: test web 141, tsc web, vite build, `check-ui.sh` bersih. Browser (5 baris uji sementara, sudah dihapus): 3 tombol di pesan yang benar (burst hanya anchor, grup tanpa id ke pesan sebelumnya); tombol tersembunyi sampai hover, yang gagal selalu terlihat merah; panel tanpa teks terpotong; gelap + 390 px tanpa scroll samping, tombol selalu terlihat di perangkat sentuh; panel kanan satu baris total. |
| Commit | belum | |
