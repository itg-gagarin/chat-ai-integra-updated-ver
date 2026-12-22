# Lampiran pesan masuk (media) — rencana kerja

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: agent. Dibuat: 2026-10-29.
Tugas PM: memantau dan meninjau, bukan mengeksekusi.

## 1. Masalah

Gateway produksi mengirim webhook format **public-wa-gateway** (`event_type: 'message.received'`). Contoh nyata
pesan gambar (2026-10-28, disamarkan):

```
event_type: 'message.received'
data: {
  message_id, customer_id, customer_phone, direction: 'inbound',
  message_type: 'image',
  media_url: 'https://chat.api.co.id/uploads/media/<id>.jpg',
  media_status: 'ok',
  channel: 'whatsapp', phone_number_id, business_phone,
  raw: { id: 'wamid…', from, timestamp, type: 'image', image: { … } }   // isi `image` belum terlihat ([Object])
}
```

Sistem sekarang:
- `PublicWaMessageReceivedEventSchema` (packages/shared/src/schemas.ts) tidak punya `media_url` / `media_status`,
  sehingga zod **membuang** keduanya; mapper (`apps/api/src/channels/channel-webhook.mapper.ts`) hanya meneruskan
  `type` + `content`. `raw` diabaikan.
- Akibat: tidak ada `media_url` / `mime_type` / nama file yang tersimpan → deteksi CV (berbasis nama file) tidak
  pernah aktif, dan email forward ke PIC hanya berisi "Lampiran: image (file tidak tersedia, minta ulang ke
  pengirim)". Data lokal 2026-10-28: 10 gambar + 1 dokumen, semuanya tanpa link.
- Tipe di luar `text/image/document/audio/video/location` (mis. **sticker**) ditolak validasi (400) → gateway
  mengulang kirim.
- Pengunduh lampiran (`PicForwardingService`) selalu mengirim `Authorization: Bearer DEVICE_TOKEN` ke URL media
  apa pun.

## 2. Spesifikasi

### 2.1 Penerimaan (format public-wa-gateway)
- Skema menerima `data.media_url` (URL https, nullable/optional) dan `data.media_status` (string, optional).
  Kolom lain yang tidak dikenal tetap boleh (jangan gagal karena kolom baru dari gateway).
- Dari `data.raw[<type>]` (bentuk WhatsApp Cloud API: `image|document|video|audio|sticker` berisi mis.
  `mime_type`, `caption`, `filename`, `id`, `sha256`) ambil **bila ada**: `mime_type`, `filename` (dokumen),
  `caption`. Baca secara defensif — `raw` bentuknya tidak dijamin; tidak ada yang wajib.
- Mapper meneruskan ke `IncomingMessage.message`: `media_url`, `mime_type`, `filename` (tambahkan ke skema
  `IncomingMessageSchema` bila belum ada), `media_status`, dan `text` = `data.content` atau, bila kosong,
  caption dari `raw`.
- `media_status` selain `ok` (atau `media_url` kosong untuk tipe media): pesan tetap diproses; lampiran dianggap
  tidak tersedia (perilaku sekarang).
- Format lama (`wa-gateway`, `event: 'message'`) tidak berubah.
- **Stiker:** terima `message_type: 'sticker'`. Perlakukan sebagai sapaan tanpa isi: OTHERS / `greeting` tanpa
  memanggil model (sesuai `rule/categories.yaml`: "a sticker … greeting"), sehingga mengikuti kebijakan
  forward/balasan greeting yang ada. Jangan memicu balasan "berkas Anda sudah kami terima".
- **Tipe lain yang belum didukung** (mis. `reaction`, `contacts`, `interactive`, `button`, `unsupported`):
  jawab webhook 200 dan catat sebagai diabaikan (seperti event yang tidak didukung sekarang) — jangan 400,
  supaya gateway tidak mengulang kirim selamanya. Jangan buat percakapan untuk itu.

### 2.2 Keamanan unduhan media
- Unduh hanya URL `https:` yang host-nya ada di allowlist env baru, mis. `MEDIA_URL_ALLOWED_HOSTS`
  (koma; default berisi host gateway sekarang, `chat.api.co.id`, dan host `WA_GATEWAY_BASE_URL` bila ada).
  Host lain → tidak diunduh (catatan "file tidak tersedia"), dicatat di log.
- `Authorization: Bearer DEVICE_TOKEN` **hanya** dikirim bila host media sama dengan host gateway yang memang
  memakai token itu (mis. host `FORWARD_WA_URL`/`WA_GATEWAY_BASE_URL` sesuai konfigurasi lama). Untuk
  `chat.api.co.id` (link publik) unduh **tanpa** token, kecuali dibuktikan perlu.
- Batas ukuran 18 MB dan timeout yang ada tetap. Ikuti redirect hanya ke host allowlist.

### 2.3 Hilir
- Deteksi CV memakai `filename` dari `raw` (dan dari URL bila tidak ada).
- Email forward ke PIC melampirkan file (perilaku yang sudah ada) — nama file: `filename` bila ada, kalau tidak
  dari URL + ekstensi dari `mime_type`.
- Dashboard (inbox thread + export Excel): pesan berlampiran menampilkan jenis + nama file dan tautan
  "Open file" ke `media_url` (buka di tab baru, `rel="noopener noreferrer"`), mengikuti skill `intec-ui`.
  Untuk gambar boleh pratinjau kecil bila sederhana; tidak wajib.
- Playground simulasi tidak wajib mendukung lampiran.

### 2.4 Test
- Mapper: payload contoh di §1 (gambar tanpa caption), dokumen dengan `raw.document.filename` + caption, video,
  sticker, tipe tak dikenal (200, diabaikan), `media_status` ≠ ok, kolom tambahan tak dikenal, `raw` aneh/null.
- Unduhan: host allowlist vs tidak, token hanya untuk host gateway, redirect ke host lain ditolak, >18 MB.
- Klasifikasi: sticker → greeting tanpa panggilan model; dokumen bernama `CV_….pdf` → `has_cv`.
- Semua test lama tetap lulus.

## 3. Kriteria selesai
- Test API + web lulus, `tsc` API + web bersih, `vite build` lulus, `check-ui.sh` bersih; paket `@integra/shared`
  dibangun ulang bila diubah (cek cara konsumsinya: `dist`).
- Tidak ada WhatsApp/email sungguhan terkirim selama pengembangan (unduhan diuji dengan fetch di-mock).

## 4. Catatan
- Pesan berlampiran yang sudah masuk sebelum perbaikan tidak bisa dipulihkan (link tidak pernah disimpan).

## 5. Status

| Langkah | Status | Catatan |
|---|---|---|
| Spesifikasi | selesai (2026-10-29) | |
| Implementasi (agent) | selesai (2026-10-29) | Modul baru `apps/api/src/pic/media-download.ts`; mapper + skema shared menyimpan `media_url`, `media_status`, `mime_type`, `filename`, caption dari `raw`; sticker = greeting; tipe lain dijawab 200 dan diabaikan; tautan "Open file" di inbox + kolom Lampiran di Excel. |
| Review PM | **lulus** (2026-10-29) | Loop unduhan dibaca langsung: allowlist + https dicek di setiap redirect (manual, maks 3), token dipilih ulang per host dan hanya untuk host `FORWARD_WA_URL`, ukuran dibatasi saat membaca. Test API 1280, test web 119, tsc API + web, vite build, `check-ui.sh` bersih; api + worker dibangun ulang dan sehat. Produksi: `make build-prod` → `pnpm -r build` ikut membangun `@integra/shared`. |
| Belum diuji | — | Pengiriman file nyata end-to-end (butuh pesan dari nomor tim + email PIC sungguhan); tampilan tautan "Open file" di browser (butuh login). |
| Commit | menunggu keputusan user | Tanpa `channels.controller.ts` (console.log debug milik user). |
