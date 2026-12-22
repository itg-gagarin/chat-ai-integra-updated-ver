# Human take over (rencana kerja)

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: agent. Dibuat: 2026-10-23.
Tugas PM: memantau dan meninjau, bukan mengeksekusi.

## 1. Keputusan user (2026-10-23)

| Topik | Keputusan |
|---|---|
| Inti | Admin bisa **take over** sebuah percakapan. Sejak itu bot **tidak boleh membalas otomatis** sampai percakapan **ditutup**. |
| Membalas | **Dari dashboard**: kotak balas di thread Conversations; dikirim lewat nomor WhatsApp bisnis (WA gateway pelanggan yang sama dengan auto-reply), tercatat di riwayat. |
| Forward ke PIC | **Berhenti** selama take over. Pesan pelanggan tetap disimpan dan diklasifikasi (untuk laporan), tetapi tidak di-forward. |
| Kembali ke bot | **Tidak ada** "Return to AI". Hanya **Close**. Pesan pelanggan berikutnya setelah close memulai percakapan baru yang ditangani bot. |
| Peran | Take over, balas, dan close: **semua peran kecuali VIEWER** (SUPER_ADMIN, RULE_EDITOR, KNOWLEDGE_EDITOR, ANALYST). VIEWER hanya melihat. Service token (worker) **tidak** boleh. |

## 2. Spesifikasi

### 2.1 Status dan data
- Status sesi baru `TAKEN_OVER` (tambahkan ke `SESSION_STATUS` di `apps/api/src/intake/conversation-session.service.ts`;
  kolom `conversations.status` tidak punya CHECK).
- `conversation_state.takeover = { by_admin_id, by_email, by_name, at }` (diisi saat take over; dipertahankan saat close
  untuk riwayat).
- Take over boleh dari `AI_ACTIVE`, `INTAKE`, `HANDED_OVER`, `CONTACT_SENT`. Dari `CLOSED`: tolak (409). Sudah
  `TAKEN_OVER`: idempoten (kembalikan keadaan sekarang, tidak menimpa pengambil alih pertama).
- Take over dari `INTAKE`: intake **dihentikan tanpa** hand over ke PIC (tidak ada forward, sesuai keputusan).
  `closeConversation` saat ini meng-hand-over intake yang sedang berjalan — itu hanya berlaku untuk status `INTAKE`,
  jadi percakapan `TAKEN_OVER` yang ditutup tidak memicunya. Pastikan tetap begitu.
- Close tetap memakai endpoint yang ada (`POST /channels/conversations/:id/close`); status jadi `CLOSED`.

### 2.2 Alur pesan masuk saat `TAKEN_OVER`
- `ChannelMessageService.accept`: percakapan `TAKEN_OVER` dihitung **terbuka** (pesan masuk menempel ke percakapan itu,
  tidak membuat percakapan baru), berapa pun lamanya, sampai ditutup.
- Orchestrator: jalur khusus seperti `silentAfterContact` tetapi **dengan klasifikasi** (label `classifier`) — tanpa
  auto-reply, tanpa forward, tanpa intake, tanpa salutation, dan **tanpa pemecahan "new matter"** (ganti topik tidak
  membuat percakapan baru selama take over). Alasan plan: mis. `auto_reply.reason = 'taken_over'`,
  `forward.reason = 'taken_over'`.
- Status kategorisasi pesan tersebut: `auto_reply_status = 'SKIPPED'`, `forward_status = 'SKIPPED'` (atau nilai lain yang
  sudah ada dan jelas di UI; jangan menambah nilai baru tanpa migrasi CHECK). Dashboard/laporan tidak boleh
  menghitungnya sebagai "gagal" atau "perlu tindakan".
- **Race guard:** `ChannelMessageService.complete` memeriksa ulang status percakapan tepat sebelum mengirim auto-reply,
  PIC contact, handover line, dan forward. Bila sekarang `TAKEN_OVER` (atau `CLOSED` karena take over), **tidak kirim**,
  catat sebagai SKIPPED dengan alasan take over. Ini menutup celah pesan yang sudah antre sebelum tombol ditekan.
- **Sweeper** (`sweepIntakes`, `expiredRelays`, `expiredContactWindows`) **tidak pernah** menutup atau meng-hand-over
  percakapan `TAKEN_OVER`.

### 2.3 Balasan agen
- Endpoint `POST /channels/conversations/:id/messages` body `{ text, client_message_id }` (text 1–4096 karakter setelah
  trim; `client_message_id` uuid dari browser untuk idempotensi).
  - Peran: semua kecuali VIEWER; service token ditolak.
  - Hanya bila status `TAKEN_OVER` (selain itu 409 dengan pesan jelas).
  - Kirim lewat `GatewayClientService.send` ke nomor pelanggan dengan idempotency key `agent-{client_message_id}`.
  - Simpan `conversation_messages` OUTBOUND, role `ASSISTANT`, `content = { type:'text', text, author: { kind:'agent',
    admin_id, email, name } }`, dan `delivery_attempts` kind baru **`AGENT_REPLY`** (migrasi baru: perluas CHECK
    `delivery_attempts_kind_check`; cek nomor migrasi terakhir di `apps/api/migrations/`).
  - Kirim ulang dengan `client_message_id` yang sama tidak boleh mengirim dua kali.
  - Gagal kirim: kembalikan error yang bisa ditampilkan; pesan tersimpan dengan status gagal agar bisa dicoba lagi.
  - **Jendela 24 jam WhatsApp:** bila pesan pelanggan terakhir > 24 jam lalu, API tetap mencoba (gateway yang
    menentukan) tetapi UI memperingatkan sebelumnya.
- **Pengaman development (wajib):** bila `NODE_ENV !== 'production'`, balasan agen hanya boleh ke nomor yang ada di
  allowlist testing mode (`TestingModeService.allows`); selain itu 409 "Replies from a development server only go to
  testing-mode numbers". Tujuannya: gateway pelanggan adalah produksi, development tidak boleh mengirim WhatsApp
  sungguhan ke pelanggan.
- Tampilan riwayat: balasan agen ditandai "Name (agent)" dan dibedakan dari balasan AI.

### 2.4 API yang ada
- `GET /channels/conversations` dan `/:id` mengembalikan status `TAKEN_OVER` dan data `takeover` (by, at). Filter
  `status=TAKEN_OVER` didukung.
- Endpoint take over: `POST /channels/conversations/:id/takeover` (peran seperti 2.3).
- Laporan/Overview: percakapan `TAKEN_OVER` terlihat sebagai status tersendiri; pesan yang di-skip karena take over
  tidak dihitung sebagai kegagalan. Metrik baru tidak wajib.

### 2.5 Frontend (`apps/web`) — wajib mengikuti skill `.claude/skills/intec-ui/`
- Status baru "Taken over" (pill + filter di toolbar inbox, label di Overview/tabel bila daftar status muncul di sana).
- Thread header: tombol **Take over** (dengan ConfirmDialog yang menjelaskan: bot berhenti membalas dan forward ke PIC
  berhenti sampai percakapan ditutup; tidak bisa dikembalikan ke bot) — hanya untuk peran yang boleh dan status yang
  boleh. Satu tombol advance per layar: Take over adalah aksi advance di layar ini saat tersedia.
- Saat `TAKEN_OVER`: banner "Taken over by {name} · {formatDateTime}", **composer** (textarea; Enter kirim, Shift+Enter
  baris baru; tombol Send), peringatan 24 jam bila relevan, peringatan development bila nomor tidak di allowlist
  (dari error API), status kirim per pesan (sending / sent / failed + retry dengan `client_message_id` yang sama),
  dan Close session tetap tersedia. VIEWER: read-only dengan `Locked`.
- Thread dan daftar diperbarui berkala selama `TAKEN_OVER` (mis. refetch 5 detik) supaya pesan pelanggan baru terlihat.
- Tidak ada "Return to AI".

### 2.6 Test
- API (vitest): take over dari tiap status yang boleh + dari CLOSED (409) + idempoten; peran (VIEWER/service token
  ditolak); accept menempelkan pesan ke percakapan TAKEN_OVER; orchestrator tidak membalas/forward/intake/new matter;
  race guard di `complete`; sweeper melewati TAKEN_OVER; balasan agen: hanya saat TAKEN_OVER, idempoten, tersimpan,
  gagal kirim; pengaman development (allowlist); close dari TAKEN_OVER tidak memicu hand over intake.
- Web (node:test): helper status/presentasi baru dan logika composer yang murni.

## 3. Kriteria selesai
- Test API + web lulus, `tsc` API + web bersih, `vite build` lulus, `check-ui.sh` bersih, migrasi berjalan
  (`docker compose restart api` menjalankan `pnpm db:migrate`).
- **Tidak ada WhatsApp atau email sungguhan terkirim selama pengembangan.** Pengiriman diuji dengan unit test (gateway
  di-mock). Uji end-to-end hanya ke nomor allowlist testing mode milik tim, dan hanya bila user mengizinkan.

## 4. Status

| Langkah | Status | Catatan |
|---|---|---|
| Spesifikasi | selesai | |
| Implementasi (agent) | selesai (2026-10-23) | Sempat terhenti karena limit sesi, dilanjutkan. Migrasi `021_agent_reply`. |
| Review PM | **lulus** (2026-10-23) | Test API 1159, test web 100, tsc API + web, vite build, `check-ui.sh` bersih, migrasi 021 tercatat. Race guard di `complete` (cek di awal, sebelum auto-reply, sebelum forward) dan urutan balasan agen (status + pengaman dev dicek sebelum simpan; klaim `delivery_attempts` sebelum kirim; idempoten) dibaca langsung di kode. Tampilan dicek dengan 1 percakapan sintetis (dihapus lagi). |

### Penyimpangan dari spesifikasi (diterima PM)
- Pengaman dev memakai `TestingModeService.listed()` (cek daftar nomor walau testing mode mati), bukan `allows()` yang meloloskan semua nomor saat testing mode mati.
- Close kini juga menolak VIEWER dan service token (sebelumnya semua peran admin bisa).
- Resend forward ditolak (409) selama TAKEN_OVER.
- Status SENT tidak pernah ditimpa SKIPPED saat job diulang.

### Syarat deploy produksi
- `/opt/chat-ai-integra/.env` **harus** berisi `NODE_ENV=production`. Bila tidak, balasan agen di produksi selalu ditolak sebagai "development server". Mengubah ke `production` juga mengaktifkan cek konfigurasi: `JWT_SECRET` dan `ADMIN_PASSWORD` tidak boleh nilai bawaan, kalau tidak API gagal start — periksa dulu.
- Migrasi 021 berjalan otomatis lewat `make build-prod`.

### Catatan kecil
- Balasan agen tanpa baris `delivery_attempts` (hanya terjadi pada data buatan) tampil "Failed"; balasan nyata selalu punya baris itu.
