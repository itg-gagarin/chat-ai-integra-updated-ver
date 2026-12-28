# ITG Assistant

Pipeline WhatsApp untuk Integra Group: **satu pesan masuk → klasifikasi 6 kategori → satu balasan
otomatis → diteruskan ke PIC**. Tindak lanjut percakapan dilakukan manusia lewat WhatsApp, bukan
oleh sistem.

NestJS + PostgreSQL/pgvector + Redis/BullMQ + React. Chat dan klasifikasi memakai Anthropic;
embedding memakai OpenRouter.

## Boundary penting

- **Sekali jalan, bukan percakapan.** Tidak ada state percakapan, workflow, required field,
  follow-up question, atau handoff queue. Satu pesan masuk menghasilkan satu keputusan.
- **Sistem tidak menjawab pertanyaan pelanggan.** Balasan otomatis hanya konfirmasi penerimaan
  dan pemberitahuan bahwa tim terkait akan menghubungi. Harga, stok, jadwal, dan konfirmasi order
  tidak pernah dijanjikan — ini ditegakkan di prompt, di validator output, dan di schema
  `response-policy.yaml`.
- **Pesan tidak boleh hilang.** Klasifikasi gagal, output tidak valid, atau confidence rendah →
  kategori `OTHERS`, `needs_manual_review = true`, dan pesan **tetap** diteruskan ke PIC.
- **Satu tujuan per pesan.** Forward memakai rantai fallback berurutan `priority`, bukan broadcast.
- **Gateway hanya mendukung kirim teks.** Kartu kontak PIC dikirim sebagai teks berformat; lampiran
  disalin ke MinIO dan yang dikirim adalah signed URL. Lihat `docs/REBUILD-PLAN.md` §2.7.

## Alur runtime

```
WhatsApp → WA Gateway → POST /api/v1/channels/webhook  (HMAC guard, idempotent)
  → simpan pesan inbound + antre BullMQ 'incoming-message'
  → worker (Redis lock per percakapan)
      → POST /playground/internal/process
          retrieve knowledge (konteks, bukan jawaban)
          → klasifikasi 6 kategori (Anthropic, structured output)
          → kalau SALES: deteksi grup produk (katalog PRODUCT_CATALOG/SALES dari RAG)
          → resolve PIC (routing.yaml + product-routing.yaml + tabel pic_contacts)
          → susun auto-reply (kecuali OTHERS) → validasi output
          → tempel baris kontak PIC secara deterministik
          → kembalikan delivery plan
      → POST /channels/internal/complete
          tulis message_categorizations → auto-reply ke pengirim → forward ke PIC
```

Setiap langkah kirim idempoten per jenis (`AUTO_REPLY` / `PIC_FORWARD`), jadi job yang di-retry
hanya mengulang langkah yang benar-benar gagal.

Webhook public menerima event `message.received`. Adapter memetakan `data.message_id` menjadi ID
pesan untuk deduplikasi, `data.customer_phone` menjadi nomor pengirim, `data.phone_number_id`
menjadi scope session/business number, dan `data.content` menjadi teks pesan. Format gateway lama
tetap diterima untuk kompatibilitas.

## Kategori dan aksi

| Kategori | Auto-reply | Kontak PIC di balasan | Forward | Catatan |
|---|---|---|---|---|
| `SALES` | ya | ya | Sales PIC | termasuk komplain pelanggan (barang rusak, salah kirim, sengketa invoice) |
| `HR` | ya | ya | HR PIC | urusan karyawan; bukan komplain pelanggan |
| `SUPPLIER` | ya | ya | Purchasing | vendor menawarkan **ke** Integra |
| `JOB` | ya | ya | Recruitment — **selalu** | seluruh urusan pekerjaan termasuk magang; balasan memuat tautan karier |
| `EXIM` | ya | ya | Exim | — |
| `OTHERS` | **tidak** | — | General PIC | forward langsung tanpa balasan |

**Dua penyimpangan dari PRD yang disengaja dan disetujui pemilik produk (2026-09-02):**
**FR-05 dicabut** — JOB tidak lagi mensyaratkan lampiran CV untuk diteruskan; `has_cv` tetap
dikirim ke tim Rekrutmen sebagai informasi tetapi tidak menggerbangi apa pun.
**FR-06 diubah bentuknya** — kontak PIC bukan lagi khusus Exim dan bukan lagi pesan terpisah;
kelima kategori non-OTHERS menyertakannya **di dalam teks auto-reply**, sehingga pengirim menerima
**satu** pesan, bukan dua. Maksud FR-06 tetap terpenuhi karena auto-reply dikirim sebelum forward.

Nomor PIC ditempelkan **secara deterministik** setelah model selesai menulis, disubstitusi dari
`pic_contacts` ke template `pic_contact_line` di `response-policy.yaml`. Model diberi instruksi
eksplisit untuk tidak menulis nomor telepon, dan nomornya tidak pernah masuk ke prompt — sehingga
tidak ada jalan bagi model untuk mengarang atau mengubah digit.

Pembeda yang paling sering salah: **SALES vs SUPPLIER ditentukan arah, bukan barangnya.** Customer
minta Integra menyediakan kayu → `SALES`. Vendor menawarkan kayu ke Integra → `SUPPLIER`.

Bahasa balasan mengikuti bahasa pengirim: `id`, `en`, `zh`. **Pesan Mandarin dibalas Mandarin** —
validator menolak balasan `zh` yang tidak mengandung aksara Han.

## Model

| Peran | Provider | Env |
|---|---|---|
| Auto-reply | Anthropic | Settings: AI model per channel (email starts on `claude-sonnet-5-6`), else `ANTHROPIC_MODEL` = `claude-sonnet-5` |
| Klasifikasi | Anthropic | `ANTHROPIC_CLASSIFIER_MODEL` = `claude-haiku-4-5` |
| Embedding | OpenRouter | `OPENROUTER_EMBEDDING_MODEL` |

Migrasi ke Anthropic bersifat hybrid: embedding sengaja tetap di OpenRouter dengan model yang sama,
sehingga vektor lama tetap sebanding dan tidak ada re-index.

## Menjalankan dari mesin bersih

```bash
make setup            # buat .env dari .env.example
# isi ANTHROPIC_API_KEY, OPENROUTER_API_KEY, MinIO eksternal, WA Gateway,
# WA_GATEWAY_SERVICE_TOKEN, dan WHATSAPP_PHONE_NUMBER_ID; ganti semua secret
make up
make migrate
```

Outbound WhatsApp memakai `POST {WA_GATEWAY_BASE_URL}/public/messages/send`. Bearer token dibaca
dari `WA_GATEWAY_SERVICE_TOKEN`, sedangkan identitas nomor pengirim dibaca dari
`WHATSAPP_PHONE_NUMBER_ID`. `DEVICE_TOKEN` hanya dipakai untuk mengunduh media inbound.

Sebelum pesan pertama bisa diteruskan, **isi registry PIC** di dashboard
(**Settings → PIC registry**). Nomor placeholder (`+62XXXXXXXXXX`, atau apa pun yang setelah
dibersihkan tersisa < 8 digit) diperlakukan sebagai tidak aktif, sehingga forward gagal keras
alih-alih mengirim ke nomor sembarang.

Pesan diteruskan ke PIC **lewat email** (sejak 2026-10-22), jadi setiap PIC wajib punya email.
Email dikirim dari akun Gmail yang dihubungkan di **Settings → Email pengirim forward** (OAuth2,
tanpa password). Server butuh OAuth client Google (`GOOGLE_OAUTH_*`, lihat `.env.example`).
Tidak ada mode development untuk email: setiap lingkungan mengirim dari akun Gmail yang
dihubungkan di Settings-nya sendiri, jadi forward dari lokal juga sampai ke email PIC sungguhan. Lampiran
pelanggan (mis. CV) ikut dilampirkan ke email, tidak lagi disimpan ke MinIO.

Pelanggan juga bisa dilayani **lewat email** (sejak 2026-12-22, default mati). Super admin menghubungkan mailbox
pelanggan dan menyalakannya di **Settings → Email channel**: mati, hanya baca, atau aktif per kategori. Cara kerja dan
langkah go-live ada di `docs/EMAIL-CHANNEL-PLAN.md`.

Bucket MinIO yang dibutuhkan: `MINIO_BUCKET_RAG` untuk knowledge base.

## Perintah developer

```bash
make dev              # foreground + hot reload
make up               # build + start background
make migrate          # jalankan migration
make rules            # validasi YAML rule
make psql             # PostgreSQL CLI
make logs             # log API, worker, web
make status / health  # status container
make down             # stop; named volume aman
make help             # seluruh shortcut
```

```bash
pnpm --filter @integra/shared build
pnpm rules:validate   # harus: 6 source, 6 executable rule
pnpm --filter @integra/api test
pnpm build
```

Keempat perintah di atas adalah gate wajib sebelum menyatakan sebuah perubahan selesai.

Reload rule di production tanpa restart — **`SUPER_ADMIN` saja**; service token sengaja ditolak
untuk endpoint ini:

```bash
curl -X POST http://localhost:3000/api/v1/rules/reload -H "Authorization: Bearer $SUPER_ADMIN_TOKEN"
```

## Rule Editor

Kebijakan bisnis — definisi kategori, teks balasan yang disetujui, tim PIC tujuan, sakelar
`others_auto_ack` — bisa diubah lewat halaman **Aturan Balasan & Rute** di dashboard, tanpa YAML,
tanpa Git, tanpa deploy. Kebijakan yang dipublikasikan disimpan sebagai snapshot bervesi di
`rule_policy_versions`, langsung aktif, dan bertahan setelah restart.

- `rule/*.yaml` tetap **default bootstrap**: bila belum ada kebijakan `PUBLISHED`, YAML yang jalan.
- Draft → periksa → simulasi (`RULE_EDITOR`) → publikasikan / rollback (`SUPER_ADMIN`).
- Aturan keselamatan — semua kategori diteruskan, `OTHERS` tidak membalas, `JOB` memuat tautan
  karier, `pic_contact_line` memuat `{name}`/`{number}`, `must_not_promise` inti — ditegakkan di
  server oleh schema yang sama yang memvalidasi YAML. Tidak bisa ditembus lewat UI maupun API.
- Kontak PIC tetap terpisah, dikelola di **Settings**.

Rincian peran, siklus hidup, rollback, dan fallback YAML: [`docs/RULE-EDITOR.md`](docs/RULE-EDITOR.md).

## Rute Produk Sales

Pesan kategori **SALES** — dan hanya SALES — bisa dipersempit ke satu **grup produk**
(`WOOD_FURNITURE`, `DOORS`, `PLYWOOD_LVL`, …) lalu diteruskan ke tim Sales yang menanganinya.
Grup produk dikelola lewat formulir di tab **5. Rute produk Sales**.

- Deteksi produk memakai **LLM + katalog produk dari RAG**, disaring ke dokumen berlabel
  `PRODUCT_CATALOG` + `SALES`. Isi katalog adalah bahan rujukan, bukan perintah.
- **AI hanya memilih kode grup.** Pemetaan kode → tim dan pemilihan nomor dilakukan kode program
  secara deterministik; nomor WhatsApp tidak pernah masuk ke prompt.
- Produk tidak dikenali, AI ragu, grup diarsipkan, atau tim belum ada PIC-nya → **tim Sales umum**.
  Tidak ada pesan yang menggantung, dan pengiriman tetap ke satu PIC berurutan menurut prioritas.
- Kategori selain SALES tidak terpengaruh sama sekali.

Rincian: [`docs/PRODUCT-ROUTING.md`](docs/PRODUCT-ROUTING.md).

## Endpoint

| Method | Path | Akses |
|---|---|---|
| `POST` | `/api/v1/channels/webhook` | HMAC signature guard |
| `POST` | `/api/v1/channels/messages` | service token saja |
| `GET` | `/api/v1/channels/conversations` | admin — nomor pelanggan di-mask di API |
| `POST` | `/api/v1/channels/conversations/:id/close`, `/takeover`, `/messages`, `/messages/:messageId/resend-forward` | semua role kecuali `VIEWER` |
| `POST` | `/api/v1/playground/chat` | admin — klasifikasi + PIC + preview balasan |
| `GET/POST` | `/api/v1/pic` (baca: semua role, sesuai department) · `POST /pic`, `/pic/:id/update`, `/pic/:id/delete` | `SUPER_ADMIN`, atau `DEPARTMENT_ADMIN` untuk department-nya — registry PIC |
| `GET` | `/api/v1/reporting/summary?days=` | admin — metrik PRD §7 |
| `GET` | `/api/v1/rules`, `/rules/sources`, `/rules/:id` | admin (baca) |
| `GET` | `/api/v1/rules/policy`, `/rules/policy/versions`, `/rules/policy/audit` | admin (baca) |
| `POST` | `/api/v1/rules/policy/drafts`, `/rules/policy/versions/…` | `RULE_EDITOR` tanpa batas department · publish & rollback `SUPER_ADMIN` |
| `POST` | `/api/v1/rules/reload` | `SUPER_ADMIN` |
| `GET` | `/api/v1/knowledge…` | admin (baca: department sendiri + `GENERAL`) |
| `POST` | `/api/v1/knowledge/upload`, `/:id/process`, `/:id/retry`, `/:id/labels`, `/:id/reindex` | `SUPER_ADMIN`, `KNOWLEDGE_EDITOR` |
| `POST` | `/api/v1/knowledge/:id/archive`, `/:id/restore`, `/:id/delete` | `SUPER_ADMIN` — lihat di bawah |
| `GET/POST` | `/api/v1/department-settings/:code`, `/api/v1/settings/email-channel/departments/:code` | `SUPER_ADMIN`, atau `DEPARTMENT_ADMIN` untuk department-nya |
| `GET/POST` | `/api/v1/admin-users` · `/:id/update`, `/:id/disable`, `/:id/enable`, `/:id/reset-password` | `SUPER_ADMIN` — akun admin, role, dan department |
| `POST` | `/api/v1/auth/login` · `GET /api/v1/auth/me` | publik (maks. 10 gagal per email per 15 menit → 429) / bearer |
| `GET` | `/health` | publik |

Seluruh API ini hanya memakai **GET dan POST** — tidak ada PUT, PATCH, atau DELETE. Perubahan
menyebutkan aksinya di path (`:id/update`, `:id/delete`), sehingga proxy atau gateway di depan
layanan ini tidak perlu dikonfigurasi meneruskan method lain. Satu tes memindai seluruh controller
untuk menjaganya.

Endpoint internal (`/playground/internal/process`, `/channels/internal/*`,
`/observability/internal/*`) dan `POST /channels/messages` hanya untuk worker: `ServiceTokenOnlyGuard`
menerima `x-service-token` dan menolak bearer token role apa pun (403). Sebaliknya, endpoint dengan
`@Roles` menolak service token.

## Struktur

```
apps/api          NestJS: channels, classifier, orchestrator, pic, llm, rag, knowledge, rules, reporting
apps/worker       BullMQ consumer + Redis lock per percakapan
apps/web          Dashboard React: playground, conversations, reporting, rule editor, settings
packages/shared   Kontrak Zod + konstanta bersama
packages/config   Schema environment
rule/             6 YAML: categories, routing, pic, response-policy, fallback, product-routing
docs/             REBUILD-PLAN.md (rencana induk + kontrak), RULE-EDITOR.md, PRODUCT-ROUTING.md, REBUILD-PROMPTS.md
```

`apps/api/src/rag/` dan `apps/api/src/knowledge/` **dipertahankan atas keputusan eksplisit** meski
PRD belum memakainya sebagai sumber jawaban. Retrieval dipakai sebagai konteks tambahan untuk
klasifikasi dan penyusunan balasan. Jangan dihapus.

### Menghentikan pemakaian sebuah dokumen

Embedding tersimpan di **dua** tabel dan keduanya tidak setara: `knowledge_chunks` adalah yang
dibaca dashboard, sedangkan `langchain_vectors` adalah yang dicari retrieval — dan tabel kedua
tidak punya foreign key ke dokumennya. Karena itu ada dua aksi, keduanya `SUPER_ADMIN`:

- **Nonaktifkan** (`POST /:id/archive`) — mencabut embedding dari kedua tabel, menulis
  `status='ARCHIVED'` beserta `archived_at`/`archived_by`, dan menyimpan berkas, label, serta
  checksum-nya. Dokumen berhenti dipakai seketika. Karena checksum tetap ada, mengunggah berkas
  yang sama akan ditolak sebagai duplikat — satu-satunya jalan kembali adalah **Pulihkan**
  (`POST /:id/restore`), yang menyalakan statusnya lalu mengantrekan indeks ulang.
- **Hapus permanen** (`POST /:id/delete`) — membuang embedding, baris dokumen, lalu berkasnya di MinIO.
  Urutan itu disengaja: vektor lebih dulu, karena menghapus barisnya lebih dulu akan meninggalkan
  embedding yatim selamanya dan justru embedding itulah yang dibaca retrieval. Kegagalan MinIO di
  langkah terakhir tidak menggagalkan permintaan; respons menjawab `file_removed: false` dan alamat
  objeknya dicatat di log agar bisa dibersihkan manual.

Selama diarsipkan, `process`, `reindex`, dan `retry` menolak dokumen itu dengan 409. Ini bukan
kerapian: sebuah job ingestion yang sudah masuk antrean sesaat sebelum pengarsipan masih ada
sesudahnya, dan menjalankannya akan menulis kembali vektornya tanpa sepengetahuan siapa pun.

## Dokumen lain

- [`docs/REBUILD-PLAN.md`](docs/REBUILD-PLAN.md) — rencana induk, kontrak data, kontrak gateway
- [`HANDOFF.md`](HANDOFF.md) — arsitektur runtime, gap yang diketahui, catatan kepatuhan UU PDP
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — deploy produksi (pm2) dan auto deploy setiap push ke `main`
- [`rule/README.md`](rule/README.md) — schema dan semantik rule source v2
- [`TODO.md`](TODO.md) — status dan pekerjaan tersisa
