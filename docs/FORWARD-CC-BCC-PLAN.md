# CC dan BCC untuk email forward ke PIC (rencana kerja)

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: satu agent. Dibuat: 2026-10-23.

## 1. Keputusan user (2026-10-23)

| Topik | Keputusan |
|---|---|
| Cakupan | **Global**: satu daftar CC dan satu daftar BCC, ikut di **semua** email forward ke PIC (semua kategori/desk, termasuk follow-up relay, resend forward, dan handover intake oleh sweeper). |
| Email uji | **Tidak** ikut CC/BCC. "Kirim email uji" hanya ke alamat yang diketik. |
| Tempat | Settings → tab **Email sender**. |

## 2. Spesifikasi

### Backend (`apps/api`)
1. **Penyimpanan:** `app_settings` key `forward_recipients`, value `{ "cc": string[], "bcc": string[] }`. Tanpa migrasi
   (tabel sudah ada). `updated_by` diisi admin yang menyimpan (pakai `knownAdmin`, seperti career link).
2. **Service** (mis. `ForwardRecipientsService` di `apps/api/src/mail/`): `get()` untuk Settings (dengan
   `updated_at` + email pengubah), `current()` untuk pengirim — dibaca dari memori, disegarkan berkala
   (pola `CareerLinkService`: cache + refresh 60 detik, langsung diperbarui di proses yang menyimpan).
3. **Endpoint** di bawah `api/v1/settings/...` (mis. `GET/POST /settings/forward-recipients`):
   - GET: semua peran admin.
   - POST: **SUPER_ADMIN** saja (sama dengan Gmail, testing mode, career link).
   - Validasi (zod + pipe `ZodBody` yang sudah ada, pesan error bahasa Inggris yang bisa ditampilkan form):
     alamat email valid; di-trim dan di-lowercase; duplikat di daftar yang sama dihapus; **maksimal 20 per daftar**;
     alamat yang sama tidak boleh ada di CC **dan** BCC (tolak dengan pesan jelas); daftar kosong boleh.
4. **Pengirim:**
   - `OutgoingMail` mendapat `cc?: string[]` dan `bcc?: string[]`; `MailerService` meneruskannya ke nodemailer.
   - `PicForwardingService.forwardContent` menambahkan CC/BCC dari `current()` ke **setiap** forward, dikurangi
     alamat email PIC tujuan itu sendiri (tidak menerima salinan dobel).
   - **Penolakan penerima:** saat ini `MailerService` menganggap email gagal bila `info.rejected` tidak kosong.
     Ubah agar **hanya penolakan alamat `to` (PIC)** yang menggagalkan pengiriman. Penolakan alamat CC/BCC dicatat
     sebagai warning di log (alamat disamarkan sebagian) dan **tidak** menggagalkan forward / memicu PIC cadangan.
   - Email uji (`GmailController.test`) **tanpa** CC/BCC.
   - Idempotensi, rantai cadangan PIC, threading (`In-Reply-To`), dan `delivery_attempts` tidak berubah.
5. **Test** (vitest, gaya spec yang ada): validasi service (format, dedupe, batas 20, CC∩BCC), endpoint + peran,
   mailer meneruskan cc/bcc, forwarding menambah cc/bcc dan membuang alamat PIC, CC ditolak tidak menggagalkan
   forward, `to` ditolak tetap gagal, email uji tanpa cc/bcc.

### Frontend (`apps/web`) — wajib mengikuti skill `.claude/skills/intec-ui/`
- Card baru di tab **Email sender**, di bawah card Gmail: judul mis. "Forward copies", subtitle singkat.
- Dua daftar (CC, BCC): tambah alamat (input + tombol), hapus per alamat, tampil sebagai daftar/pill yang bisa
  dihapus; validasi di form sama dengan server; error server per field ditampilkan.
- Teks bantu: CC terlihat oleh PIC dan semua penerima; BCC tersembunyi; berlaku untuk semua forward; setiap
  penerima dihitung dalam batas kirim harian Google Workspace.
- Simpan dengan tombol `commit` (indigo). Non-SUPER_ADMIN: read-only dengan `Locked`. Tampilkan "Last changed …
  by …" memakai helper format tanggal.
- Tanpa perubahan pada perilaku card lain.

## 3. Kriteria selesai
- Test API + web lulus, `tsc` web + API bersih, `vite build` lulus, `check-ui.sh` bersih.
- Tidak ada email sungguhan terkirim saat pengembangan (Gmail lokal terhubung ke akun asli: **jangan** memicu forward
  atau email uji; uji pengiriman hanya lewat unit test dengan mailer di-mock).

## 4. Status

| Langkah | Status | Catatan |
|---|---|---|
| Spesifikasi | selesai | |
| Implementasi (agent) | selesai (2026-10-23) | `ForwardRecipientsService` + controller (`GET/POST /settings/forward-recipients`), CC/BCC di `PicForwardingService.compose`, aturan penolakan: hanya `to`; card "Forward copies" di tab Email sender. |
| Review PM — kode + cek otomatis | **lulus** | Cakupan file sesuai; logika penolakan dan titik CC/BCC diperiksa; email uji tanpa CC/BCC; POST khusus SUPER_ADMIN. Test API 1110, test web 86, tsc API + web, vite build, `check-ui.sh` bersih. GET mengembalikan daftar kosong. |
| Review PM — visual | **lulus** (2026-10-23) | Card tampil di tab Email sender; tambah alamat (huruf kecil otomatis), tolak alamat tidak valid, tolak alamat yang sama di CC dan BCC; Save copies = commit (indigo), aktif hanya bila ada perubahan. Terang + gelap × 1280/390px: tanpa scroll horizontal, tanpa kontras < 4,5. Tidak ada yang disimpan (GET tetap kosong). |
| Commit | menunggu keputusan user | |
