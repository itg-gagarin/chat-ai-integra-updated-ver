# Observabilitas: token per panggilan model, correlation id, alarm (rencana kerja)

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: agent. Dibuat: 2026-10-29.
Tugas PM: memantau dan meninjau, bukan mengeksekusi.

## 1. Kondisi sekarang (diverifikasi di kode, 2026-10-29)

| Hal | Kondisi | Bukti |
|---|---|---|
| Token disimpan | Hanya untuk balasan yang benar-benar dikirim: `token_input`/`token_output` di baris ASSISTANT `conversation_messages`. | `apps/api/src/channels/channel-message.service.ts:832-851` (`persistAssistantMessage`) |
| Token dibuang | Provider mengembalikan `usage` untuk setiap panggilan, tetapi pemanggil berikut hanya memakai `result.content`: classifier kategori, deteksi produk (khusus Sales), ekstraksi intake (khusus tahap intake), contextualizer RAG, rag-chain. | `classifier.service.ts:236`, `:279`; `intake/sales-intake.service.ts:201`; `rag/query-contextualizer.service.ts:10`; `rag/rag-chain.service.ts:22`; `llm/anthropic.provider.ts:140-150` |
| Titik pusat | Semua panggilan chat lewat `LlmService.chat` / `structuredChat` (`llm/llm.service.ts`) — satu tempat untuk mencatat. | |
| Alur proses | Worker tidak memanggil model; worker memanggil API lewat HTTP (`/channels/internal/claim`, `/playground/internal/process`, `/channels/internal/complete`, `/channels/internal/intake/sweep`, `/knowledge/:id/process`). Semua panggilan model terjadi di proses API. | `apps/worker/src/main.ts` |
| Log | Sebagian JSON (`orchestrator_single_shot`, `webhook_event_unsupported`, `agent_reply_sent`, `job_completed`, `job_failed`), banyak peringatan masih teks biasa. `orchestrator_single_shot` tidak memuat `conversation_id` / `inbound_message_id`. | `orchestrator.service.ts:403` |
| Korelasi | Tidak ada correlation id. Satu-satunya jejak: `jobId` BullMQ `incoming-<channel>-<external_message_id>` yang dicatat worker. | `channel-message.service.ts:176` |
| Alarm | Tidak ada. | |

## 2. Tujuan

1. Setiap panggilan model (chat + structured) tercatat: tujuan panggilan, model, token (input, output, cache read, cache
   write), latensi, berhasil/gagal, dan id percakapan/pesan bila ada.
2. Satu correlation id per pesan masuk, terlihat di log webhook (API) → job (worker) → claim/process/complete (API)
   → setiap panggilan model.
3. Alarm dasar untuk kondisi yang membuat bot diam atau boros biaya.

## 3. Spesifikasi

### 3.1 Pencatatan panggilan model
- **Tabel baru** `llm_calls` (migrasi `022_llm_calls.sql`):
  `id uuid pk, created_at timestamptz default now(), correlation_id text, purpose text not null,
  conversation_id uuid null, inbound_message_id uuid null, source text not null ('channel'|'playground'|'knowledge'|'system'),
  model text, input_tokens int, output_tokens int, cache_read_input_tokens int, cache_creation_input_tokens int,
  latency_ms int, status text not null ('ok'|'error'), error text null`.
  Indeks: `(created_at)`, `(conversation_id)`, `(correlation_id)`. Tanpa FK keras ke percakapan (Playground tidak
  punya baris DB; penghapusan percakapan tidak boleh gagal karena log).
- **`purpose`** wajib, nilai tetap: `classify_category`, `classify_product`, `intake_extract`, `reply`,
  `rag_contextualize`, `rag_answer` (tambah bila ada pemanggil baru). Diteruskan lewat `ChatOptions` baru
  (mis. `purpose`), bukan ditebak dari prompt.
- **Pencatatan di `LlmService`** (satu tempat), setelah panggilan selesai atau gagal. Konteks (correlation id,
  conversation/inbound id, source) diambil dari konteks request (§3.2), bukan ditambahkan ke setiap tanda tangan fungsi.
- **Tidak boleh menggagalkan alur**: insert dilakukan tanpa menunggu (fire-and-forget dengan `catch` → log warn).
  Gagal mencatat ≠ gagal membalas.
- **Tidak menyimpan isi prompt atau jawaban** (privasi; nomor dan pesan pelanggan sudah ada di tabel percakapan).
- Kolom `token_input`/`token_output` di `conversation_messages` tetap diisi seperti sekarang (kompatibel).
- **Retensi**: hapus baris `llm_calls` lebih tua dari `LLM_CALLS_RETENTION_DAYS` (default dan minimum 365; total token per hari tetap disimpan) lewat sweep harian
  yang sudah ada polanya (maintenance queue), atau job baru yang sederhana.
- Embedding (`embed`) tidak wajib dicatat tokennya di tahap ini (OpenRouter tidak selalu memberi usage); boleh dicatat
  jumlah teks + latensi bila mudah.

### 3.2 Correlation id
- **Pembuatan**: saat webhook diterima (`ChannelMessageService.accept`), buat `correlation_id` (UUID) per pesan masuk
  dan simpan di data job BullMQ. Pesan yang digabung (burst) memakai id job yang diproses; id pesan lain yang ikut
  digabung dicatat di log claim.
- **Worker**: kirim header `x-correlation-id` di setiap `fetchJson` ke API; sertakan `correlation_id` di log
  `job_completed` / `job_failed`. Job tanpa id (sweep, knowledge) → worker membuat id baru per job.
- **API**: middleware Nest membaca `x-correlation-id` (atau membuat baru bila tidak ada, termasuk request dashboard),
  menyimpannya di `AsyncLocalStorage` bersama `conversation_id`/`inbound_message_id` bila endpoint mengetahuinya
  (claim/process/complete mengisinya dari body). Balas dengan header yang sama.
- **Log**: helper kecil untuk log JSON (`event`, `level`, `correlation_id`, `conversation_id`, `inbound_message_id`
  otomatis dari konteks). Wajib dipakai di: `orchestrator_single_shot` (tambahkan id percakapan/pesan),
  log channel-message, intake, forward PIC, dan peringatan model tidak tersedia (classifier, produk, intake) yang
  sekarang teks biasa. Tidak perlu mengubah seluruh log aplikasi sekaligus.
- **Jangan menyentuh** `apps/api/src/channels/channels.controller.ts` bila bisa dihindari (berisi `console.log` debug
  milik user yang belum di-commit). Bila terpaksa, jangan hapus baris itu dan jangan ikutkan ke commit tanpa izin user.

### 3.3 Alarm
Pemeriksaan berkala (mis. tiap 5 menit, di maintenance queue worker → endpoint internal API), dengan aturan:

| Alarm | Kondisi (default, bisa diatur env) |
|---|---|
| Model gagal | ≥ 5 panggilan `llm_calls.status='error'` dalam 15 menit |
| Job gagal | ≥ 3 job `process-incoming` gagal permanen dalam 15 menit (hitung dari BullMQ failed set / log) |
| Antrean macet | Ada job incoming menunggu > 10 menit melewati jadwalnya |
| Forward PIC gagal | ≥ 3 `forward_status='FAILED'` dalam 1 jam |
| Lonjakan token | Total token hari ini > `ALERT_DAILY_TOKEN_LIMIT` (default kosong = nonaktif) |

- **Saluran**: lihat §5 keputusan user. Usulan PM: email lewat Gmail yang sudah terhubung (`MailerService`), ke daftar
  `ALERT_EMAILS`.
- **Anti-spam**: alarm yang sama paling banyak sekali per `ALERT_COOLDOWN_MINUTES` (default 60); kirim satu email
  "pulih" saat kondisi hilang. Status terakhir disimpan di `app_settings` atau tabel kecil.
- **Dev**: alarm tidak mengirim email kecuali `ALERTS_ENABLED=true` (default false di dev, sesuai aturan tidak ada
  email sungguhan dari development); di dev cukup log `alert_triggered`.

### 3.3a Penerima alarm diatur dari Settings (permintaan user 2026-10-29)
- Daftar penerima alarm **tidak lagi dari env `ALERT_EMAILS`** (hapus env itu; belum pernah dideploy), tetapi dari
  Settings: bagian baru "Alert recipients" (berbagai email) di halaman Settings, dekat bagian CC/BCC forward.
- Ikuti pola `apps/api/src/mail/forward-recipients.service.ts` + `forward-recipients.controller.ts` + UI CC/BCC yang
  ada: disimpan di `app_settings` (key mis. `alert_recipients`), alamat di-trim + huruf kecil + tanpa duplikat, pola
  validasi yang sama (`FORWARD_RECIPIENT_PATTERN`), maksimal 20, hanya **SUPER_ADMIN** yang boleh menyimpan, role lain
  boleh melihat sesuai aturan halaman Settings sekarang; catat `updated_at` / `updated_by_email` dan log event
  perubahan (jumlah saja, bukan alamat). Pakai ulang skema/helper yang ada, jangan duplikasi pola regex.
- `ALERTS_ENABLED` tetap env (sakelar utama, default false; pengaman development). Settings menampilkan status
  sakelar itu secara read-only (mis. "Alert emails are off on this server (ALERTS_ENABLED)") supaya admin tahu
  kenapa email belum terkirim.
- Bila `ALERTS_ENABLED=true` tetapi daftar kosong: tidak mengirim, log `alert_no_recipients` (sekali per cooldown).
- Alarm membaca daftar dari setting yang tersimpan setiap kali cek (boleh pakai cache singkat seperti
  `ForwardRecipientsService`).
- Tidak ada tombol "kirim email uji" (aturan: tidak ada email sungguhan dari development).
- Update `.env.example` dan `docs/DEPLOY.md` (hapus `ALERT_EMAILS`, jelaskan Settings → Alert recipients).
- Test: validasi (alamat salah, duplikat, >20, huruf besar), hanya SUPER_ADMIN, alarm memakai daftar dari setting,
  daftar kosong → tidak kirim. Web: form mengikuti skill `intec-ui`, `check-ui.sh` bersih.

### 3.4 Dashboard (wajib, keputusan user §5)
- Reporting → kartu "Model usage" mengikuti filter rentang tanggal Reporting yang ada: token per hari per `purpose`
  dan per model, jumlah panggilan dan yang gagal, latensi p50/p95.
- Detail percakapan → bagian "Model calls" untuk percakapan itu: waktu, purpose, model, token input/output/cache,
  latensi, status (error ditampilkan ringkas). Diurutkan waktu; kelompokkan per correlation id (satu pesan masuk).
- Endpoint baru di API dengan hak akses yang sama seperti Reporting / detail percakapan (Viewer boleh lihat).
- Mengikuti skill `intec-ui`. Teks UI berbahasa Inggris seperti bagian dashboard lain.

### 3.5 Test
- `LlmService`: berhasil → satu insert dengan purpose/usage/konteks; gagal → insert status error lalu error dilempar
  ulang; insert gagal → panggilan tetap berhasil.
- Setiap pemanggil (classifier kategori/produk, intake, reply, RAG) mengirim `purpose` yang benar.
- Middleware: header dipakai bila ada, dibuat bila tidak; konteks terbaca di dalam service async.
- Worker: header dikirim; log membawa `correlation_id`.
- Alarm: tiap aturan memicu/tidak memicu sesuai ambang; cooldown; email "pulih"; `ALERTS_ENABLED=false` → tidak kirim.
- Semua test lama lulus.

## 4. Kriteria selesai
- Test API + worker + web lulus; `tsc` bersih; `vite build` lulus; `check-ui.sh` bersih bila web diubah.
- Migrasi berjalan di DB lokal; satu pesan uji lewat Playground menghasilkan baris `llm_calls` untuk classifier dan
  balasan dengan correlation id yang sama.
- Tidak ada WhatsApp/email sungguhan terkirim selama pengembangan (alarm diuji dengan mailer di-mock).
- `docs/DEPLOY.md` / `.env.example` mencatat env baru.

## 5. Keputusan user (2026-10-29)

| # | Pertanyaan | Keputusan |
|---|---|---|
| 1 | Saluran alarm | **Email via Gmail yang sudah terhubung**, ke `ALERT_EMAILS` |
| 2 | Tampilan di dashboard | **Kartu "Model usage" di Reporting dan daftar panggilan model di detail percakapan** (keduanya wajib, §3.4) |
| 3 | Retensi `llm_calls` | **90 hari** |
| 4 | Estimasi biaya | **Token saja dulu**; tanpa tabel harga |

## 6. Status

| Langkah | Status | Catatan |
|---|---|---|
| Spesifikasi | selesai (2026-10-29) | |
| Keputusan user (§5) | selesai (2026-10-29) | Email Gmail; Reporting + per percakapan; 90 hari; token saja |
| Implementasi (agent) | selesai (2026-10-29) | Migrasi `022_llm_calls.sql`; `LlmCallRecorder` dipanggil dari `LlmService` (purpose wajib di 7 pemanggil); `CorrelationMiddleware` + AsyncLocalStorage; worker `api-client.ts` mengirim `x-correlation-id`; `logEvent`; alarm `alert-check` (5 menit) + `llm-calls-retention` (harian) di maintenance queue; kartu Model usage + panel Model calls. Tambahan: indeks `inbound_message_id`. Embedding tidak dicatat. Forward gagal dihitung dari `classified_at`. |
| Review PM | **lulus** (2026-10-29) | Dibaca: recorder (tanpa await, catch → warn, tanpa isi prompt), `LlmService` (error dicatat lalu dilempar ulang), middleware, endpoint internal (AdminGuard + tolak user dashboard, hanya token servis). `channels.controller.ts` hanya berisi console.log user. Dijalankan ulang: test API 1328, worker 19, web 130; tsc API/web/worker bersih; vite build; `check-ui.sh` bersih; kartu Model usage tampil (kosong) di Reporting. |
| Penerima alarm di Settings (§3.3a) | selesai + review PM **lulus** (2026-10-29) | Settings → Email sender → kartu "Alert recipients" (key `alert_recipients`); helper `emailAddressList` / `storedAddressList` dipakai bersama forward CC/BCC; editor `address-list.tsx` dipakai kedua kartu. `ALERT_EMAILS` dihapus. Simpan: AdminGuard + RolesGuard SUPER_ADMIN (token servis ditolak). Dijalankan ulang: test API 1344, worker 19, web 135; tsc API/web/worker; vite build; `check-ui.sh` bersih; kartu tampil di browser (status off + daftar kosong). |
| Commit | selesai (`38c2a0f`) | Tanpa `channels.controller.ts` dan `ui-reference/`. Push memicu deploy produksi (migrasi 022). |
| Aktifkan alarm di produksi | menunggu user | `.env` produksi: `ALERTS_ENABLED=true`; isi penerima di Settings → Alert recipients; lalu `pm2 restart integra-api integra-worker` (atau deploy berikutnya). |
