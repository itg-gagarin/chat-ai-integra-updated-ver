# Playground sebagai simulasi WhatsApp (rencana kerja)

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: agent. Dibuat: 2026-10-28.
Tugas PM: memantau dan meninjau, bukan mengeksekusi.

## 1. Tujuan dan keputusan user (2026-10-28)

Playground saat ini hanya satu thread chat (`POST /playground/chat`, transkrip + sesi dipegang browser, hilang saat
reload). Ubah menjadi **simulasi WhatsApp**: pesan yang diketik admin diperlakukan seperti pesan masuk WhatsApp dan
diproses menjadi **conversation** dengan logika **sama persis** dengan jalur WhatsApp. Conversation simulasi **tidak
disimpan di database**, melainkan di **localStorage** browser.

| Topik | Keputusan |
|---|---|
| Penggabungan bubble | **Disimulasikan**: pesan beruntun digabung seperti di WhatsApp. Jeda default sama dengan `INBOUND_DEBOUNCE_MS` (25 detik), bisa diperpendek di UI (mis. 3 detik), plus tombol "Process now". |
| Kejadian berbasis waktu | Tombol **"Advance time"** per kontak/percakapan (mis. +30 menit, +2 jam, +25 jam, atau nilai bebas) lalu menjalankan sweeper simulasi: intake ditinggal pembeli → hand over, jendela relay habis → close, masa tenang setelah kontak (CONTACT_SENT) habis → close. |
| Pelanggan | **Beberapa kontak simulasi** (nama + nomor contoh), masing-masing dengan riwayat percakapannya sendiri seperti inbox. |
| Aksi admin | **Close session** dan **Take over + balas** (balasan agen hanya tercatat di simulasi). Testing mode **tidak** disimulasikan. |

## 2. Prinsip wajib: satu sumber logika

"Sama persis" berarti **keputusan tidak boleh disalin** ke kode Playground. Setiap keputusan yang sekarang terikat
ke database di jalur WhatsApp harus diekstrak menjadi fungsi murni (tanpa I/O) yang dipakai **bersama** oleh jalur
WhatsApp dan simulasi, minimal:

1. **Penerimaan pesan** (`ChannelMessageService.accept`): percakapan mana yang masih terbuka untuk kontak ini
   (CLOSED tidak; CONTACT_SENT hanya selama masa tenang `followUpRedirectHours()`; TAKEN_OVER selalu terbuka),
   kapan percakapan baru dibuat. Grup/broadcast dan testing mode tidak relevan untuk simulasi.
2. **Penggabungan bubble** (`InboundBurstService`): pesan mana yang digabung ke satu pemrosesan dan teksnya
   (sama dengan cara `coveredBy`/`claim` menyusun burst).
3. **Langkah orchestrator**: sudah dipakai bersama (`OrchestratorService.process` dengan `session` dari luar).
4. **Penyelesaian** (`ChannelMessageService.complete`): hasil per pesan — status auto-reply/forward
   (SENT/SKIPPED/WITHHELD/UNROUTED…; di simulasi "SENT" berarti *akan terkirim*), pemecahan **new matter** ke
   percakapan baru (`handOverAndMove`), aturan take over (tanpa balasan/forward), dan perpindahan sesi
   (`planSessionAdvance`, sudah bersama).
5. **Sweeper** (`sweepIntakes`, `expiredRelays`, `expiredContactWindows`, hand over intake basi): syarat waktu
   dan hasilnya (termasuk baris handover ke pembeli bila ada) sebagai fungsi murni berparameter `now`.

Jalur WhatsApp yang sudah ada harus **tetap berperilaku sama** setelah ekstraksi (test lama tetap lulus). Tambahkan
test kesetaraan: untuk skenario yang sama, fungsi murni yang dipanggil jalur WhatsApp dan simulasi menghasilkan
keputusan yang sama.

## 3. Spesifikasi

### 3.1 API (tanpa tulis database, tanpa kirim)
- Endpoint simulasi baru di bawah `api/v1/playground/...` (AdminGuard), mis.:
  - `POST /playground/simulate/inbound` — input: snapshot kontak simulasi (semua percakapannya dari localStorage),
    pesan baru (teks, waktu simulasi), → output: keputusan penerimaan (percakapan mana / baru).
  - `POST /playground/simulate/process` — input: snapshot percakapan + burst pesan yang jatuh tempo + waktu
    simulasi → menjalankan langkah yang sama dengan worker + `complete`, → output: pesan keluar (balasan bot, baris
    handover), hasil per pesan (kategori, status, PIC, alasan), sesi baru, dan bila ada new matter: percakapan baru.
  - `POST /playground/simulate/sweep` — input: snapshot + waktu simulasi baru → output: perubahan dari sweeper.
  - Bentuk endpoint boleh berbeda selama prinsip §2 dipenuhi; yang penting server tetap sumber logika dan
    browser hanya menyimpan state.
- **Tidak ada** penulisan ke tabel apa pun (conversations, messages, categorizations, delivery_attempts, contacts,
  app_settings), **tidak ada** antrean BullMQ, **tidak ada** kiriman WhatsApp/email. PIC forward hanya dilaporkan
  ("would forward to … by email"). Balasan agen saat take over hanya dikembalikan untuk dicatat.
- Panggilan model AI (klasifikasi, balasan) tetap sungguhan seperti Playground sekarang.
- Payload dari browser divalidasi (zod) dan dibatasi ukurannya (jumlah kontak, percakapan, pesan) agar
  localStorage yang dimanipulasi tidak bisa membebani server.
- `POST /playground/chat` lama boleh dipertahankan sementara atau digantikan; sebutkan di laporan.

### 3.2 Frontend (`apps/web/src/pages/playground*`) — wajib mengikuti skill `.claude/skills/intec-ui/`
- Tata letak seperti inbox (List): daftar **kontak simulasi** + percakapannya, thread, panel konteks (klasifikasi,
  routing & delivery "would send", handover/sesi, kontak). Gunakan ulang komponen inbox bila memungkinkan, tanpa
  mengubah perilaku inbox sungguhan.
- Kelola kontak simulasi: tambah (nama + nomor contoh; default nomor placeholder seperti `628000000…`), ubah nama,
  hapus. Pesan diketik sebagai kontak itu.
- Penggabungan bubble: pesan beruntun menunggu sesuai jeda (pengaturan jeda, default 25 detik, bisa diperpendek),
  terlihat "Waiting n s to merge…", tombol **Process now**.
- **Advance time**: jam simulasi per kontak (ditampilkan), tombol cepat +30m/+2h/+25h dan isian bebas, lalu sweeper
  simulasi berjalan dan hasilnya tampil sebagai event di thread.
- Aksi: **Close session**, **Take over** (ConfirmDialog sama dengan inbox) + composer balasan agen (tidak dikirim).
  Tanpa Return to AI (sama dengan produksi).
- Penyimpanan: localStorage dengan versi skema (mis. `integra_playground_v1`), semua akses dalam try/catch,
  batas ukuran wajar dan pesan bila penuh; tombol **Reset playground** (dengan konfirmasi) dan **Export JSON**
  (opsional) untuk berbagi skenario.
- Label jelas di mana pun: "Simulation — nothing is sent or stored on the server".

### 3.3 Test
- API: test kesetaraan per fungsi murni yang diekstrak (WhatsApp vs simulasi), test endpoint simulasi (tanpa tulis
  DB: database di-mock dan dipastikan tidak ada INSERT/UPDATE/DELETE; gateway/mailer/queue tidak dipanggil),
  skenario: burst digabung, intake berjalan lalu ditinggal → advance time → hand over, kontak dikirim →
  CONTACT_SENT → pesan dalam masa tenang tidak dibalas → advance +25h → percakapan baru, new matter dipecah, take
  over → bot diam, close → pesan berikutnya percakapan baru.
- Web: logika store/reducer localStorage dan penjadwalan burst (murni) dengan node:test.

## 4. Kriteria selesai
- Test API + web lulus (termasuk semua test lama jalur WhatsApp), `tsc` API + web bersih, `vite build` lulus,
  `check-ui.sh` bersih.
- Bukti tidak ada tulis DB/kiriman pada jalur simulasi (test + cek tabel lokal tetap kosong setelah uji manual).
- Tidak ada WhatsApp/email sungguhan terkirim selama pengembangan.

## 5. Status

| Langkah | Status | Catatan |
|---|---|---|
| Spesifikasi | selesai (2026-10-28) | |
| Implementasi (agent) | selesai (2026-10-28) | Sempat terhenti karena limit sesi, dilanjutkan. Aturan bersama di `apps/api/src/channels/conversation-rules.ts`; simulasi di `orchestrator/playground-simulation.*`; pratinjau forward tanpa kirim di `pic/pic-forward-preview.service.ts`; UI di `apps/web/src/pages/playground/`. |
| Review PM — kode + cek otomatis | **lulus** (2026-10-28) | Test API 1211 (termasuk 25 test kesetaraan WhatsApp vs simulasi), test web 115, tsc API + web, vite build, `check-ui.sh` bersih. Refactor jalur WhatsApp diperiksa: `accept` tetap satu transaksi, `claim` burst tetap `FOR UPDATE`. Layanan simulasi tanpa DB/antrean/gateway/mailer (diuji). |
| Review PM — visual | **lulus**, 2 perbaikan kecil diminta (2026-10-28) | Uji langsung: 2 bubble digabung (jeda 3 s) → SALES/DOORS intake → +25h → intake diserahkan (UNROUTED, PIC lokal tanpa email) → ditutup sweeper. Jumlah baris DB sama sebelum/sesudah, 0 baris untuk nomor simulasi. Terang + gelap × 1440/390: tanpa scroll horizontal, kontras lulus. Perbaikan: label input Name di dialog Add contact; tanggal pada event/pesan yang jatuh di hari lain dari jam simulasi. |
| Perbaikan kecil | **lulus** (2026-10-28) | Input Name/Number di dialog kontak berlabel (dicek: "Name", "Number"); waktu di thread menampilkan tanggal saat hari berganti ("2026-10-29 15:21 · Closed by the sweeper"). Test web 116. |
| Commit | menunggu keputusan user | Tanpa `channels.controller.ts` (hanya berisi console.log debug milik user). |
| Catatan | — | `console.log("Webhook …")` di `channels.controller.ts` bukan bagian fitur ini — **jangan ikut di-commit**. |
