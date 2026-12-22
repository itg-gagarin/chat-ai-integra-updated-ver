# Engineering Handoff — ITG Assistant

Dokumen operasional untuk agent atau engineer berikutnya. Rencana induk beserta kontrak data ada di
[`docs/REBUILD-PLAN.md`](docs/REBUILD-PLAN.md); dokumen ini menjelaskan **kondisi nyata sistem
sekarang**, apa yang belum selesai, dan batas kepatuhan data.

## Snapshot

- Rebuild Stage 0–9 selesai. Sistem sudah menjadi pipeline sekali jalan, bukan orkestrator
  percakapan multi-turn.
- Gate terverifikasi: `pnpm --filter @integra/shared build`, `pnpm rules:validate` (5 source,
  6 executable rule), `pnpm --filter @integra/api test` (18 file, 247 test), `pnpm build`.
- Migration terakhir: `006_pic_contacts_reconcile`.
- **Belum pernah mengirim pesan WhatsApp sungguhan.** Seluruh test memakai mock.

## Penyimpangan dari PRD yang disengaja (2026-09-02)

Disetujui pemilik produk. **Jangan dikembalikan ke bunyi PRD tanpa keputusan baru.**

- **FR-05 dicabut.** JOB tidak lagi mensyaratkan lampiran CV. Seluruh urusan pekerjaan — lamaran,
  pertanyaan lowongan, magang, pertanyaan proses rekrutmen — masuk JOB dan **selalu** diteruskan.
  `has_cv` tetap ada di hasil klasifikasi dan tetap disebut di teks forward bila ada lampiran,
  tetapi tidak menggerbangi apa pun.
- **FR-06 diubah bentuknya.** Kontak PIC bukan lagi kartu terpisah khusus Exim. Kelima kategori
  non-OTHERS membawanya **di dalam teks auto-reply**; pengirim menerima satu pesan, bukan dua.
  Maksud FR-06 tetap terpenuhi karena auto-reply dikirim sebelum forward.
- Balasan JOB **wajib** memuat `https://career.integragroup-indonesia.com/career`. Validator
  menolak balasan JOB yang menghilangkan atau mengubah tautan itu, dan sistem jatuh ke template
  yang sudah pasti memuatnya.

Nomor PIC **ditempel secara deterministik**: `PromptService.withPicContact()` mensubstitusi
`{name}`/`{number}` pada `pic_contact_line` di `response-policy.yaml` setelah model selesai. Nomor
tidak pernah masuk prompt, dan model diinstruksikan tidak menulis nomor telepon sama sekali —
jadi model tidak punya kesempatan mengarang digit.

## Yang berubah dari sistem lama

Klaim berikut **sudah tidak berlaku** dan sengaja dicatat supaya tidak muncul lagi di dokumen atau
kode: persona "customer service sales", workflow + required field + `next_action`, business tool
registry, capability gate RAG, `business_relevance` + 21 intent + 15 topic, handoff/triage state,
dan RAG sebagai sumber jawaban ke pelanggan. Seluruh file pendukungnya sudah dihapus
(`conversation-policy`, `conversation-manager`, `intent-router`, `tools/`).

Konflik dokumentasi yang dulu tercatat sebagai Gap #5 (README dan HANDOFF menjelaskan dua produk
berbeda) ditutup di Stage 9: README, HANDOFF, `rule/README.md`, dan `TODO.md` kini satu versi.

## Alur runtime

```
WA Gateway ──POST /api/v1/channels/webhook──> API
   HMAC guard → simpan inbound (unique channel+external_message_id) → enqueue 'incoming-message'

worker (Redis lock per conversation_id, attempts: 4, exponential backoff)
   ├─ POST /playground/internal/process
   │     retrieval top-4  →  classifier (Anthropic haiku, structured output, JSON Schema)
   │     →  category-router (routing.yaml + pic_contacts)  →  prompt (response-policy.yaml)
   │     →  LLM (Anthropic sonnet, adaptive thinking, prompt cache)  →  output validator
   │     →  tempel baris kontak PIC (substitusi dari pic_contacts, bukan hasil model)
   │     →  DeliveryPlan { auto_reply, forward }
   └─ POST /channels/internal/complete
         upsert message_categorizations  →  auto-reply  →  forward ke PIC
         →  throw bila ada langkah gagal (job di-retry)
```

Orchestrator **memutuskan**, channel layer **mengirim**. Orchestrator tidak pernah memanggil
gateway sendiri.

Webhook public `message.received` dinormalisasi oleh `channel-webhook.mapper.ts`:
`data.message_id` → `external_message_id`, `data.customer_phone` → sender,
`data.phone_number_id` → session, dan `data.content` → teks. Kontrak gateway lama tetap didukung.

## Peta kode

| Path | Isi |
|---|---|
| `channels/` | webhook intake, idempotency, eksekusi delivery plan, ack/connection event |
| `classifier/` | klasifikasi 6 kategori; prompt dari `categories.yaml` + knowledge |
| `orchestrator/` | pipeline sekali jalan, `category-router`, output validator |
| `prompt/` | `buildAutoReply()` — satu fungsi, template dari `response-policy.yaml` |
| `pic/` | registry (resolusi berurutan priority), forwarding, CRUD admin |
| `llm/` | `ChatProvider` (Anthropic) + `EmbeddingProvider` (OpenRouter) di balik `LlmService` |
| `rag/`, `knowledge/` | **dipertahankan**; retrieval sebagai konteks, bukan sumber jawaban |
| `rules/` | loader → adapter (Zod per kind) → compiler → registry |
| `reporting/` | metrik PRD §7 |

## Database

Tabel inti: `conversations`, `conversation_messages`, `contacts`, `pic_contacts`,
`message_categorizations`, `delivery_attempts`, `channel_webhook_events`, `channel_sessions`,
`rule_sources`, `compiled_rules`, `knowledge_documents`, `knowledge_chunks`, `langchain_vectors`.

Invarian yang menopang reliability:

- `delivery_attempts` unik pada `(idempotency_key, kind)`. Baris `FAILED` **bukan** duplikat, jadi
  kegagalan transien tetap bisa di-retry. Kind `PIC_CONTACT` masih ada di CHECK constraint tetapi
  tidak pernah lagi ditulis — dibiarkan agar tidak butuh migration.
- `conversation_messages` unik pada `(channel, external_message_id)` (partial). Balasan outbound
  memakai `external_message_id = reply-<inbound_id>` sehingga retry meng-update, bukan menduplikasi.
- `message_categorizations` unik pada `inbound_message_id` — satu klasifikasi per pesan.
- `pic_contacts` unik pada `(category, wa_number)`; satu kategori boleh punya beberapa baris,
  resolusi `WHERE category=$1 AND active ORDER BY priority ASC`.

### Pelajaran migration (jangan diulang)

`005` pernah diamandemen dengan alasan "belum pernah diterapkan". Asumsi itu benar saat ditulis
tetapi kedaluwarsa: DB dev sudah menerapkan `005` versi asli, dan `schema_migrations` mencatat
**versi**, bukan isi file — sehingga amandemennya tidak akan pernah jalan di sana. `006` dibuat
untuk merekonsiliasi, dan sengaja berpagar **bentuk** (mencari constraint lewat `pg_constraint`
berdasar kolom, bukan nama), sehingga menjadi no-op pada database yang menerima `005` versi baru.

**Aturannya: jangan pernah mengedit migration yang mungkin sudah diterapkan di mana pun. Tambah
migration baru.**

## Menjalankan lokal

```bash
make setup            # buat .env
# isi ANTHROPIC_API_KEY, OPENROUTER_API_KEY, MinIO, WA_GATEWAY_BASE_URL,
# WA_GATEWAY_SERVICE_TOKEN, dan WHATSAPP_PHONE_NUMBER_ID; ganti semua default secret
make up && make migrate
```

Outbound WhatsApp dikirim melalui `POST /public/messages/send`. Bearer token berasal dari
`WA_GATEWAY_SERVICE_TOKEN`; `whatsapp_phone_number_id` berasal dari `WHATSAPP_PHONE_NUMBER_ID`.
`DEVICE_TOKEN` tetap khusus akses media inbound.

`apps/api/migrations` di-mount ke container API, jadi migration baru tidak butuh rebuild image.

## Gap dan risiko yang diketahui

1. **Registry PIC kosong.** Tidak ada satu pun nomor asli di sistem. `pic.yaml` hanya berisi
   placeholder, dan placeholder diperlakukan tidak aktif. **Sampai Settings → PIC registry diisi,
   tidak ada pesan yang bisa diteruskan.** Ini disengaja, bukan bug.
2. **Lampiran forward tersimpan di mailbox PIC** sejak forward pindah ke email (2026-10-22). CV
   dan file pelanggan lain ikut terlampir, jadi retensinya mengikuti kebijakan mailbox Google
   Workspace, bukan sistem ini.
3. *(Ditutup 2026-10-22: lampiran forward tidak lagi disimpan ke MinIO.)*
4. **Prompt caching belum diverifikasi terhadap API sungguhan.** Tata letak prefix sudah benar dan
   diuji stabil, `usage.cache_read_input_tokens` sudah di-log; angkanya baru bisa dibaca setelah
   traffic nyata.
5. **`mediaUrl` gateway belum dipastikan butuh device token atau tidak.** Desainnya tidak
   bergantung pada jawaban itu (selalu lewat MinIO), tetapi faktanya belum diuji.
6. **Gateway hanya terbukti mendukung kirim teks.** Union `type` pada `GatewayClientService`
   sengaja dibiarkan terbuka, tetapi tipe selain `text` melempar error eksplisit.
7. **`message_categorizations.pic_id` kosong bila PIC di-resolve dari `pic.yaml`**, karena id-nya
   sintetis dan kolomnya FK uuid. Hilang begitu registry di-seed.
8. **Kind policy lama masih ada di union `RuleSourceMetadata['kind']`** (`GLOBAL_POLICY` dsb.)
   walau adapter tidak pernah memancarkannya lagi. Aman dihapus kapan saja.

## Kepatuhan data pribadi (UU PDP No. 27/2022)

### Data yang meninggalkan sistem ke Anthropic

| Dikirim | Isi |
|---|---|
| Klasifikasi | Teks pesan pelanggan, hingga 6 pesan riwayat terakhir, **metadata lampiran saja** (`type`, `mime_type`, nama file), potongan knowledge base internal |
| Auto-reply | Teks pesan pelanggan, potongan knowledge base, template balasan |

**Tidak pernah dikirim:** isi lampiran/CV, nomor WhatsApp pengirim, nama kontak, `media_url`,
`DEVICE_TOKEN`, dan isi tabel `pic_contacts`. Prompt klasifikasi menyusun baris lampiran dari
metadata dan diberi label eksplisit *"contents are deliberately not provided"*; `has_cv` ditentukan
sistem dari metadata, bukan oleh model.

Ke OpenRouter hanya dikirim teks dokumen knowledge base untuk embedding — materi perusahaan, bukan
pesan pelanggan.

### Perlakuan lampiran / CV

Keputusan default: **isi CV tidak pernah dikirim ke LLM.** Alurnya (sejak 2026-10-22): file
diunduh dari gateway memakai `DEVICE_TOKEN` → **dilampirkan langsung ke email forward** untuk PIC,
dengan nama yang disanitasi. URL gateway mentah tidak pernah sampai ke PIC. File di atas
`FORWARD_ATTACHMENT_MAX_BYTES` (default 18 MB, batas Gmail 25 MB) tidak dilampirkan; email tetap
terkirim dan menyebutkan bahwa file perlu diminta ulang ke pengirim.

### Retensi dan ZDR — BELUM DITUTUP

| Item | Status |
|---|---|
| Zero-data-retention Anthropic | **Belum dikonfirmasi.** Tanpa ZDR, default retensi Anthropic berlaku pada isi pesan pelanggan yang dikirim untuk klasifikasi dan penyusunan balasan. |
| Retensi objek MinIO untuk lampiran forward | **Belum ada.** Belum ada lifecycle policy; file bertahan tanpa batas. |
| Retensi `conversation_messages` | **Belum ada.** Isi pesan pelanggan tersimpan tanpa batas waktu. |
| Dasar pemrosesan & pemberitahuan ke pengirim | **Belum ada.** Pelanggan belum diberi tahu bahwa pesannya diproses layanan AI pihak ketiga. |

Empat baris di atas adalah **prasyarat go-live**, bukan pekerjaan opsional. Langkah minimum:
aktifkan ZDR pada akun Anthropic (atau tandatangani DPA yang setara), pasang lifecycle policy pada
bucket forward, tetapkan masa simpan `conversation_messages`, dan tambahkan kalimat pemberitahuan
pada balasan otomatis pertama.

Masking: endpoint daftar percakapan me-mask nomor pelanggan **di API** (`6281••••••89`), sehingga
nomor utuh tidak pernah dikirim ke browser untuk tampilan daftar. Nomor PIC tidak di-mask karena
staf harus bisa memverifikasinya.

## Aturan kerja

1. Empat gate wajib hijau sebelum menyatakan selesai:
   `pnpm --filter @integra/shared build && pnpm rules:validate && pnpm --filter @integra/api test && pnpm build`
2. Jangan pernah mengirim pesan WhatsApp sungguhan dari development. `WA_GATEWAY_BASE_URL`
   menunjuk gateway **produksi** dan `WA_GATEWAY_SERVICE_TOKEN`-nya asli.
3. Jangan menaruh nomor WA asli, nama PIC asli, atau credential di repo — termasuk di test fixture.
4. Jangan mengedit migration yang sudah diterapkan. Tambah yang baru.
5. Disk adalah source of truth rule; database hanya turunan. Rollback rule = `git revert` YAML lalu
   `POST /api/v1/rules/reload`.
