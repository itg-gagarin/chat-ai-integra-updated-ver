# Prompt per Stage — ITG Assistant Rebuild

Setiap blok di bawah ini adalah prompt yang **ditempel ke sesi Claude Code baru** di root repo
`/Volumes/AetherCore/Dev/integra-chatbot`. Satu sesi = satu stage.

Aturan pakai:
- Kerjakan stage berurutan sesuai peta ketergantungan di `docs/REBUILD-PLAN.md` §5.
- Setelah sesi stage selesai, bawa **laporan akhirnya** kembali ke sesi pemandu untuk diverifikasi
  sebelum lanjut ke stage berikutnya.
- Kalau sesi stage menemukan kebutuhan di luar scope, ia hanya mencatat — tidak mengerjakannya.

---

## Stage 1 — LLM provider: OpenRouter → Anthropic

```text
Baca docs/REBUILD-PLAN.md lebih dulu (khususnya §2.6, §3, dan Stage 1). Kerjakan HANYA Stage 1.

Tugas: pindahkan chat + klasifikasi dari OpenRouter ke Anthropic/Claude, TAPI embedding TETAP
lewat OpenRouter dengan model yang sama persis. Ini migrasi hybrid, bukan cutover penuh.
Perilaku produk tidak berubah di stage ini.

KEPUTUSAN YANG SUDAH DIAMBIL (jangan diubah, jangan ditawar ulang):
- Embedding tetap OpenRouter, model tidak berubah. Konsekuensinya TIDAK ADA purge/re-index
  knowledge, dan tidak ada migration.
- apps/api/src/rag/, apps/api/src/knowledge/, MinIO, tabel langchain_vectors dan knowledge_chunks
  DIPERTAHANKAN untuk kebutuhan mendatang. Jangan dihapus, jangan dipangkas.
- Model: ANTHROPIC_MODEL = claude-sonnet-5 (auto-reply), ANTHROPIC_CLASSIFIER_MODEL =
  claude-haiku-4-5 (klasifikasi). Pakai string model ini persis, tanpa suffix tanggal.

Yang harus dikerjakan:
1. Tambah dependency @anthropic-ai/sdk ke apps/api.
2. Pecah interface LlmProvider di apps/api/src/llm/llm.types.ts menjadi ChatProvider
   (chat + structuredChat) dan EmbeddingProvider (embed), masing-masing dengan token DI sendiri
   (CHAT_PROVIDER dan EMBEDDING_PROVIDER). LlmService tetap menjadi facade dengan method
   chat/structuredChat/embed supaya pemanggilnya — classifier.service.ts dan
   rag/embedding.service.ts — tidak perlu ikut berubah.
3. Buat apps/api/src/llm/anthropic.provider.ts sebagai ChatProvider. Perhatikan: SDK Anthropic
   memakai field `system` terpisah, BUKAN message ber-role system di dalam array messages
   seperti implementasi OpenRouter sekarang — jadi perlu konversi. Assistant prefill ditolak 400
   di model generasi ini. Untuk structuredChat gunakan structured outputs (output_config.format),
   bukan prefill; tetap validasi hasilnya dengan Zod milik pemanggil; pertahankan retry 2x.
4. Persempit apps/api/src/llm/openrouter.provider.ts menjadi EmbeddingProvider: BUANG chat() dan
   structuredChat(), PERTAHANKAN embed() beserta helper request()/retry/timeout-nya. JANGAN hapus
   file ini.
5. Wiring ulang apps/api/src/llm/llm.module.ts.
6. Error handling: pakai kelas exception typed dari SDK (Anthropic.RateLimitError,
   Anthropic.APIError, dst.), jangan string matching. Kegagalan harus tetap melempar
   ServiceUnavailableException — seluruh kontrak fail-safe pipeline bergantung pada itu.
   Pertahankan perilaku retry untuk 429/5xx.
7. Update packages/config/src/index.ts (EnvironmentSchema) dan .env.example:
   - HAPUS hanya: OPENROUTER_MODEL, OPENROUTER_CLASSIFIER_MODEL.
   - PERTAHANKAN: OPENROUTER_API_KEY, OPENROUTER_BASE_URL, OPENROUTER_EMBEDDING_MODEL,
     OPENROUTER_TIMEOUT_MS, EMBEDDING_DIMENSION.
   - TAMBAH: ANTHROPIC_API_KEY, ANTHROPIC_MODEL, ANTHROPIC_CLASSIFIER_MODEL, ANTHROPIC_MAX_TOKENS.
8. Tulis apps/api/src/llm/anthropic.provider.spec.ts: mock SDK, uji chat, structuredChat
   (termasuk output invalid), dan pemetaan error ke ServiceUnavailableException.

Batasan:
- Jangan menyentuh classifier, orchestrator, rule, atau channel. Ini murni lapisan LLM.
- Jangan menghapus atau memangkas rag/, knowledge/, atau openrouter.provider.ts.
- Jangan commit .env atau API key.
- Jangan pakai model ID dengan suffix tanggal.

Exit criteria:
- grep -rn "OPENROUTER_MODEL\|OPENROUTER_CLASSIFIER_MODEL" apps packages .env.example kosong.
- grep -rn "OPENROUTER_EMBEDDING_MODEL" masih menghasilkan hasil, dan jalur embedding tetap utuh.
- Keempat gate hijau:
  pnpm --filter @integra/shared build && pnpm rules:validate && pnpm --filter @integra/api test && pnpm build

Laporkan di akhir: file dibuat/diubah, bentuk akhir pembagian ChatProvider vs EmbeddingProvider,
model Anthropic yang dipakai, konfirmasi bahwa jalur embedding OpenRouter masih berfungsi, dan
hasil 4 gate (angka test).
```

---

## Stage 2 — Shared contract + migration 005

```text
Baca docs/REBUILD-PLAN.md lebih dulu (khususnya §2.1, §2.2, §2.5, §3, dan Stage 2).
Kerjakan HANYA Stage 2.

Tugas: siapkan kontrak data baru dan skema database. Bersifat ADDITIF — jangan hapus schema
lama di stage ini, supaya apps/api tetap compile.

Yang harus dikerjakan:
1. packages/shared/src/constants.ts — tambah MESSAGE_CATEGORIES
   (SALES, HR, SUPPLIER, JOB, EXIM, OTHERS), FORWARD_STATUSES, DELIVERY_KINDS
   (AUTO_REPLY, PIC_FORWARD, PIC_CONTACT).
2. packages/shared/src/schemas.ts — tambah MessageCategorySchema, CategoryClassificationSchema
   (bentuk persis ada di REBUILD-PLAN §2.2), PicContactSchema, CategorizationRecordSchema.
   Jangan hapus schema lama.
3. Buat apps/api/migrations/005_pic_and_categorization.sql sesuai REBUILD-PLAN §2.5:
   tabel pic_contacts, tabel message_categorizations, dan kolom kind pada delivery_attempts
   (termasuk penyesuaian unique key idempotency agar unik per kind).
   JANGAN mengedit migration 001-004.
4. Migration harus idempoten (IF NOT EXISTS) dan aman dijalankan dua kali.

Batasan:
- Jangan mengubah classifier, orchestrator, rule, channel, atau LLM.
- Jangan menaruh nomor WA asli di migration; seed pakai placeholder atau kosongkan.

Exit criteria:
- pnpm db:migrate berjalan bersih dari database kosong, dan dijalankan dua kali tetap sukses.
- Keempat gate hijau.

Laporkan di akhir: DDL yang ditambahkan, nama schema/konstanta baru, hasil 4 gate, dan hasil
uji migrasi ganda.
```

---

## Stage 3 — Rule source v2

```text
Baca docs/REBUILD-PLAN.md lebih dulu (khususnya §2.3, §2.4, §3, dan Stage 3).
Kerjakan HANYA Stage 3.

Tugas: ganti seluruh isi rule/ dan Zod schema adapter-nya, dari model rule percakapan lama ke
model kategori → PIC. Ditambah satu amandemen prasyarat terhadap hasil Stage 2.

KEPUTUSAN YANG SUDAH DIAMBIL (jangan diubah, jangan ditawar ulang):
- Komplain pelanggan (barang rusak, salah kirim, sengketa invoice/harga) masuk kategori SALES.
  HR tetap khusus urusan HR/karyawan, bukan komplain pelanggan.
- Satu kategori boleh punya BEBERAPA nomor PIC. Pengiriman tetap ke SATU tujuan dengan fallback
  berurutan berdasarkan priority (bukan broadcast).
- others_auto_ack default false.

Yang harus dikerjakan:
0. PRASYARAT — amandemen migration 005. Migration 005 sudah ter-commit tetapi BELUM PERNAH
   diterapkan ke database mana pun, jadi editlah file itu langsung; JANGAN membuat migration 006.
   (Larangan mengedit migration berlaku untuk 001-004 yang memang sudah menempel di environment.)
   Pada apps/api/migrations/005_pic_and_categorization.sql, ubah tabel pic_contacts:
   - HAPUS constraint UNIQUE (category).
   - HAPUS kolom backup_wa_number — cadangan sekarang adalah baris lain pada kategori yang sama
     dengan priority lebih besar, bukan kolom.
   - TAMBAH kolom priority integer NOT NULL DEFAULT 100 (angka lebih kecil dicoba lebih dulu).
   - TAMBAH UNIQUE (category, wa_number) supaya satu nomor tidak terdaftar dua kali di kategori
     yang sama.
   - TAMBAH index resolusi: ON pic_contacts(category, priority) WHERE active.
   Migration harus tetap idempoten dan tetap bersih dijalankan dua kali dari database kosong.
   Sesuaikan juga PicContactSchema di packages/shared/src/schemas.ts: buang backup_wa_number,
   tambah priority (default 100).
1. Hapus rule/global.yaml, router.yaml, routing.yaml, handoff.yaml, prompt-policy.yaml,
   retrieval-policy.yaml. SEBELUM menghapus, PANEN isi router.yaml: bagian supported_domains,
   supported_business_contexts, purchase_policy, dan terutama material_request_policy berisi
   definisi domain yang matang dan langsung relevan untuk memisahkan SALES (customer meminta
   material/produk dari Integra) dari SUPPLIER (vendor menawarkan ke Integra). Pindahkan
   substansinya ke categories.yaml, jangan dibuang.
2. Buat 5 file baru sesuai REBUILD-PLAN §2.4:
   - categories.yaml (root: categories) — definisi 6 kategori untuk prompt klasifikasi,
     lengkap dengan contoh diskriminatif antar kategori yang mudah tertukar
     (mis. SUPPLIER menawarkan ke kita vs SALES membeli dari kita).
   - routing.yaml (root: routing) — mapping kategori ke aksi, persis mengikuti action matrix
     di REBUILD-PLAN §2.3.
   - pic.yaml (root: pic) — registry PIC, bentuknya mengikuti tabel pic_contacts hasil
     amandemen langkah 0: tiap kategori berisi DAFTAR entri { name, wa_number, priority, active },
     bukan satu entri tunggal. Sertakan minimal satu contoh kategori dengan dua entri agar
     bentuk daftar terbukti tervalidasi. Gunakan PLACEHOLDER nomor (+62XXXXXXXXXX), JANGAN nomor
     asli. Nomor sungguhan masuk lewat seed/env di Stage 5.
   - response-policy.yaml (root: response_policy) — gaya balasan per kategori x bahasa
     (id/en/zh), termasuk daftar hal yang tidak boleh dijanjikan (harga, stok, jadwal,
     konfirmasi order).
   - fallback.yaml (root: fallback) — perilaku low-confidence, provider down, dan flag
     others_auto_ack. KEPUTUSAN: others_auto_ack default false (OTHERS tanpa balasan otomatis,
     sesuai FR-07). Flag tetap ada supaya bisa dinyalakan tanpa ubah kode.
3. Tulis ulang Zod schema di apps/api/src/rules/rule-source-adapter.service.ts. Buang
   RoutingSchema lama, HandoffSchema, RouterPolicySchema, GlobalPolicySchema, PromptPolicySchema,
   RetrievalPolicySchema. Kind baru: CATEGORY_POLICY, EXECUTABLE, PIC_REGISTRY, RESPONSE_POLICY,
   FALLBACK_POLICY. Action set baru: SET_PIC, SEND_AUTO_REPLY, NO_AUTO_REPLY, SEND_PIC_CONTACT,
   REQUIRE_CV, MANUAL_REVIEW.
4. Sesuaikan RuleSourceMetadata.kind di packages/shared/src/schemas.ts dan allowedRoots di
   apps/worker/src/main.ts (sekitar baris 30).
5. Tulis ulang apps/api/src/rules/rule-source-adapter.service.spec.ts.
6. Tulis ulang rule/README.md.

Konsekuensi yang DITERIMA (jangan dilawan): conversation-policy.service.ts akan kehilangan
GLOBAL_POLICY/PROMPT_POLICY dan jatuh ke DEFAULT_*. Test lama yang mengasumsikan YAML lama akan
gagal — HAPUS test tersebut karena perilakunya memang sudah tidak ada lagi, dan sebutkan
alasannya di laporan. Jangan menambal conversation-policy.service.ts; file itu akan dihapus di
Stage 6.

Batasan:
- Jangan mengubah rule-file-loader, rule-registry, atau rule-compiler (loader/registry/compiler
  tetap sama; hanya schema yang berubah).
- Jangan menaruh nomor WA asli di repo.

Exit criteria:
- pnpm rules:validate menampilkan 5 source dengan kind baru.
- Migration 005 hasil amandemen tetap idempoten: jalankan pnpm db:migrate dua kali dari database
  kosong, keduanya bersih. Jangan pakai database dev integra_ai; pakai database scratch lalu buang.
- pic.yaml dengan kategori bernomor jamak lolos validasi.
- Keempat gate hijau.

Laporkan di akhir: isi ringkas tiap YAML baru, bentuk akhir pic_contacts setelah amandemen,
kind + jumlah rule dari output rules:validate, hasil uji migrasi ganda, daftar test yang dihapus
beserta alasannya, hasil 4 gate.
```

---

## Stage 4 — Classifier v2 (6 kategori)

```text
Baca docs/REBUILD-PLAN.md lebih dulu (khususnya §2.2, §2.3, §3, dan Stage 4).
Kerjakan HANYA Stage 4. Stage 1 dan Stage 3 harus sudah selesai.

Tugas: tulis ulang apps/api/src/classifier/classifier.service.ts dari mesin
business_relevance + 21 intent + 15 topic menjadi klasifikasi 6 kategori flat.

Yang harus dikerjakan:
1. Output tunggal sesuai CategoryClassificationSchema:
   { category, language (id/en/zh), confidence, has_cv, needs_manual_review, summary }.
1b. WAJIB: oper JSON Schema dari CategoryClassificationSchema ke structuredChat lewat
   ChatOptions.json_schema. Stage 1 menyiapkan dua jalur di AnthropicProvider — dengan schema
   ia memakai output_config.format (strict), tanpa schema ia jatuh ke instruksi JSON via system
   prompt. Klasifikasi harus memakai jalur strict.
2. Prompt klasifikasi dibangun dari rule/categories.yaml (lewat RuleRegistryService) DITAMBAH
   konteks knowledge dari retrieval. PRD mensyaratkan klasifikasi memakai LLM dikombinasikan
   dengan knowledge base internal, bukan keyword matching — jangan menghidupkan kembali regex
   domain.
3. has_cv ditentukan dari METADATA lampiran saja (message.type, mime_type, nama file).
   JANGAN mengirim isi CV ke LLM — ini keputusan kepatuhan data pribadi.
4. Fallback deterministik: LLM gagal, output invalid, atau confidence low
   → { category: 'OTHERS', needs_manual_review: true }. Pesan tidak boleh hilang.
5. Buang seluruhnya: business_relevance, detected_subject, skip_reason, intent, topic,
   decideBusinessScope, activeBusinessSubject, extractMaterialEntities, isMaterialRequest,
   conversationSemantic, dan semua regex domain furniture.
6. Tulis ulang classifier.service.spec.ts: 6 kategori, JOB dengan dan tanpa CV, fallback
   low-confidence, fallback provider down, dan ketiga bahasa (id/en/zh).

Batasan:
- Jangan menyentuh orchestrator, channel, atau PIC layer.
- Jangan mengubah kontrak CategoryClassificationSchema; kalau perlu berubah, hentikan dan
  laporkan.

Exit criteria:
- Keempat gate hijau.
- Tidak ada lagi referensi business_relevance / CLASSIFIER_INTENTS / CLASSIFIER_TOPICS di
  classifier.

Laporkan di akhir: ukuran file sebelum/sesudah, cara prompt klasifikasi disusun, daftar kasus
uji, hasil 4 gate.
```

---

## Stage 5 — PIC registry, forwarding, gateway

```text
Baca docs/REBUILD-PLAN.md lebih dulu (khususnya §2.3, §2.5, §3, dan Stage 5).
Kerjakan HANYA Stage 5. Stage 2 dan Stage 3 harus sudah selesai.

Tugas: bangun kapabilitas yang sama sekali belum ada di repo ini — meneruskan konten pesan ke
nomor WhatsApp PIC.

Yang harus dikerjakan:
1. apps/api/src/pic/pic-registry.service.ts — resolve kategori ke PIC dari rule/pic.yaml dan
   tabel pic_contacts. Sediakan fallback ke backup_wa_number saat PIC utama tidak aktif
   (mitigasi risiko PIC tunggal di PRD bagian 8).
2. apps/api/src/pic/pic-forwarding.service.ts:
   - forwardContent(pic, message, sender): susun pesan forward berisi kategori, nomor pengirim,
     ringkasan klasifikasi, dan isi pesan asli; kirim via GatewayClientService.
   - sendPicContact(sender, pic): kirim kartu kontak PIC ke pengirim (dipakai kategori EXIM,
     FR-06).
   - Teruskan lampiran (media_url) bila ada.
3. apps/api/src/channels/gateway-client.service.ts — JANGAN menambah tipe payload baru.
   Baca REBUILD-PLAN §2.7 lebih dulu. Gateway yang terpasang hanya terbukti mendukung
   POST /public/messages/send dengan `phone_number`, `channel: 'whatsapp'`,
   `message_type: 'text'`, `content`, dan `whatsapp_phone_number_id`. Bearer token berasal dari
   `WA_GATEWAY_SERVICE_TOKEN`; ID nomor berasal dari `WHATSAPP_PHONE_NUMBER_ID`. Pertahankan union
   `type` supaya bisa diperluas nanti, tetapi implementasikan HANYA 'text'.
3b. Kontak PIC untuk EXIM (FR-06) dikirim sebagai pesan TEKS berformat berisi nama dan nomor
   PIC, bukan vCard. Teksnya diambil dari response-policy.yaml.
3c. Forward CV untuk JOB (FR-05): unduh mediaUrl memakai DEVICE_TOKEN, simpan ke MinIO,
   lalu sisipkan signed URL ke dalam teks forward. Pakai ulang mekanisme signed URL yang sudah
   ada di knowledge/minio-storage.service.ts. Alasannya mediaUrl gateway kemungkinan butuh
   device token sehingga link mentah tidak bisa dibuka PIC. Kalau ternyata mediaUrl memang
   publik, tetap lewat MinIO agar link tidak kedaluwarsa di sisi gateway — catat temuannya.
4. Idempotency per jenis kiriman: forward-${inbound_message_id}-${pic_id},
   contact-${inbound_message_id}, reply-${inbound_message_id}. Catat ke delivery_attempts
   dengan kolom kind yang sesuai.
5. Test: pic-registry.service.spec.ts dan pic-forwarding.service.spec.ts. Cakup forward sukses,
   PIC tidak aktif sehingga jatuh ke backup, gateway gagal sehingga status FAILED dan masih
   boleh di-retry.

Batasan:
- Jangan mengubah classifier atau orchestrator.
- Jangan menaruh nomor WA asli di repo atau di test fixture.
- LARANGAN KERAS: jangan pernah benar-benar mengirim pesan WhatsApp. WA_GATEWAY_BASE_URL di .env
  menunjuk gateway PRODUKSI dan WA_GATEWAY_SERVICE_TOKEN-nya asli — satu request nyata mengirim
  pesan ke nomor orang sungguhan. Seluruh test wajib memakai mock fetch. Jangan menjalankan skrip
  ad-hoc yang memanggil `/public/messages/send`. Uji gateway nyata baru dilakukan di Stage 9.
- Resolusi PIC: satu tujuan dengan fallback berurutan
  (WHERE category=$1 AND active ORDER BY priority ASC), BUKAN broadcast. Bentuk pic.yaml dan
  tabel pic_contacts sudah final sejak Stage 3 — jangan diubah.

Exit criteria:
- Keempat gate hijau.

Laporkan di akhir: API forwarding service, bentuk payload gateway untuk contact/media (atau
blocker bila belum pasti), skema idempotency, hasil 4 gate.
```

---

## Stage 6 — Orchestrator single-shot

```text
Baca docs/REBUILD-PLAN.md lebih dulu (khususnya §2.3, §3, dan Stage 6).
Kerjakan HANYA Stage 6. Stage 4 dan Stage 5 harus sudah selesai.

Tugas: ganti orchestrator multi-turn (26 KB) dengan pipeline sekali jalan.

Pipeline target:
  persist inbound (sudah ditangani channels)
  -> retrieve knowledge context
  -> classify
  -> resolve PIC
  -> branch aksi per kategori (action matrix REBUILD-PLAN §2.3)
  -> generate auto-reply (kecuali OTHERS)
  -> output validation
  -> serahkan instruksi kirim + forward ke channel layer

Yang harus dikerjakan:
1. Tulis ulang apps/api/src/orchestrator/orchestrator.service.ts sebagai pipeline lurus.
   Buang: applyAnalysis, applyPolicyDecision, enforcePolicyDecision, safeFallback versi
   workflow, resolveConversationLanguage (pakai language dari classifier), standaloneQuery,
   dan semua jalur TOOL/RAG-as-answer/HANDOFF/DEFER.
2. Buat apps/api/src/orchestrator/category-router.service.ts: kategori -> { pic, auto_reply,
   special_action }.
3. Hapus: conversation-policy.service.ts, conversation-manager.service.ts,
   intent-router.service.ts, tools/tool-registry.service.ts beserta seluruh spec-nya.
   Sesuaikan orchestrator.module.ts dan app.module.ts.
4. Tulis ulang apps/api/src/prompt/prompt.service.ts menjadi satu fungsi
   buildAutoReply({ category, language, senderMessage, knowledgeContext }). Balasan singkat,
   sekali, dalam bahasa pengirim — PENTING: zh dibalas dalam zh, bukan en seperti aturan lama.
   Tanpa menjanjikan harga, stok, jadwal, atau konfirmasi order. Sebutkan bahwa tim terkait akan
   menindaklanjuti secara manual. Template gaya diambil dari rule/response-policy.yaml.
5. Tulis ulang apps/api/src/orchestrator/output-validator.service.ts: buang seluruh aturan
   next_action/workflow/follow-up (unexpected_follow_up_question, missing_required_field_question,
   proactive_sales_or_help_offer, dll.). Sisakan: tanpa placeholder [..], tanpa raw JSON, batas
   panjang, dan deteksi bahasa balasan yang BENAR untuk zh.
6. apps/api/src/rag/ dan apps/api/src/knowledge/ TIDAK diubah dan TIDAK dihapus — dipertahankan
   atas keputusan eksplisit untuk kebutuhan mendatang. Orchestrator cukup berhenti memakai jalur
   RAG-as-answer; retrieval tetap dipanggil, tapi hanya sebagai konteks tambahan untuk
   klasifikasi dan penyusunan auto-reply, bukan sumber jawaban ke pelanggan.
7. Sesuaikan playground.controller.ts menjadi "satu pesan masuk -> kategori + PIC + preview
   balasan".
7b. Dua hal yang sengaja ditunda dari Stage 1, kerjakan di sini saat menulis ulang generation:
   - Tetapkan budget token auto-reply yang masuk akal (max_tokens 450 sekarang terlalu sempit),
     lalu aktifkan thinking: { type: 'adaptive' } bila budgetnya memadai. Token thinking dihitung
     terhadap max_tokens.
   - Pasang prompt caching: system prompt auto-reply besar dan stabil, jadi taruh cache_control
     ephemeral pada bagian yang tidak berubah dan letakkan konten volatil (pesan pengirim,
     knowledge context) SETELAH breakpoint terakhir. Verifikasi lewat
     usage.cache_read_input_tokens; kalau nol pada request berulang, ada yang meng-invalidasi prefix.
8. Test: tulis orchestrator single-shot spec yang mencakup keenam branch kategori, termasuk JOB
   tanpa CV (kirim link job career, tidak forward), EXIM (kontak PIC dikirim sebelum forward),
   dan OTHERS (tidak ada auto-reply).

Batasan:
- Jangan menyentuh channel-message.service.ts; itu Stage 7.
- Jangan menghidupkan kembali state percakapan, workflow, atau required field.

Exit criteria:
- Keempat gate hijau.

Laporkan di akhir: bentuk akhir pipeline, file yang dihapus, daftar aturan validator yang
dipertahankan vs dibuang, hasil 4 gate.
```

---

## Stage 7 — Cutover channel + worker + perbaikan bug

```text
Baca docs/REBUILD-PLAN.md lebih dulu (khususnya §3 dan Stage 7).
Kerjakan HANYA Stage 7. Stage 6 harus sudah selesai.

Tugas: sambungkan pipeline baru ke jalur pesan nyata, dan tutup dua bug reliability yang sudah
teridentifikasi saat audit baseline.

Yang harus dikerjakan:
1. Tulis ulang complete() di apps/api/src/channels/channel-message.service.ts:
   kirim auto-reply ke pengirim (kecuali OTHERS) -> untuk EXIM kirim kartu kontak PIC lebih dulu
   -> forward konten ke PIC -> tulis baris message_categorizations.
   Buang logika lama handoff_status / WAITING_HUMAN / assigned_department.
2. apps/api/src/channels/channel-webhook.mapper.ts — pastikan media_url dan mime_type pesan
   masuk ikut tersimpan supaya deteksi CV di Stage 4 punya datanya.
3. apps/worker/src/main.ts — sesuaikan dengan pipeline baru. Pertimbangkan memindahkan
   pengiriman ke consumer queue 'outgoing' (queue-nya sudah terdaftar tapi belum punya consumer).

BUG YANG WAJIB DITUTUP:
   (a) Retry outbound mati permanen. Saat gateway.send gagal, complete() menulis baris
       delivery_attempts berstatus FAILED dengan idempotency_key yang sama, lalu melempar error
       sehingga job retry. Pada retry, pengecekan
       SELECT status FROM delivery_attempts WHERE idempotency_key=$1
       menemukan baris FAILED itu dan mengembalikan duplicate:true — jadi pengiriman TIDAK PERNAH
       dicoba ulang walaupun kegagalannya hanya sementara. Perbaiki: perlakukan sebagai duplikat
       hanya bila status bukan FAILED, atau pindahkan pengiriman ke consumer queue outgoing.
   (b) Baris ASSISTANT terduplikasi saat retry. INSERT INTO conversation_messages (... 'ASSISTANT' ...)
       di complete() tidak punya guard idempotency padahal job retry sampai 4x. Tambahkan guard.
       Manfaatkan UNIQUE (inbound_message_id) pada message_categorizations dari migration 005.
   (c) Pengecekan idempotency belum sadar `kind`. Baris
       SELECT status FROM delivery_attempts WHERE idempotency_key=$1
       di complete() tidak memfilter kolom kind, padahal sejak migration 005 unique-nya composite
       (idempotency_key, kind). Saat ini aman karena tiap jenis kiriman memakai prefix key berbeda,
       tapi begitu ada tiga jenis kiriman per pesan, query kind-agnostic ini rawan menekan retry
       kiriman yang salah. Tambahkan filter kind saat memperbaiki (a).

4. UTANG KEPATUHAN dari Stage 5 — tutup di sini, jangan tunda ke Stage 9. Lampiran forward
   (termasuk CV pelamar) saat ini disimpan di MINIO_BUCKET_RAG, bucket yang sama dengan knowledge
   base perusahaan; itu mencampur data pribadi ber-regulasi PDP dengan materi referensi internal
   di bawah satu kebijakan akses. Tambahkan env MINIO_BUCKET_FORWARDS (EnvironmentSchema +
   .env.example) dan pakai itu di pic-forwarding.service.ts. Jadikan juga
   ATTACHMENT_LINK_TTL_SECONDS sebuah env (default tetap 7 hari) supaya TTL bisa diperpendek tanpa
   deploy. Catat di laporan bahwa bucket baru perlu dibuat di MinIO eksternal — itu langkah ops,
   bukan kode.
5. CACAT dari Stage 6 — perbaiki di sini (3 baris, di luar channel tapi kecil dan penting).
   apps/api/src/llm/anthropic.provider.ts:55-58 memakai SATU predikat NO_SAMPLING_MODEL untuk dua
   pertanyaan berbeda, dengan komentar yang menyatakan kedua himpunan model itu identik. Klaim itu
   SALAH: Opus 4.6 dan Sonnet 4.6 menerima adaptive thinking DAN menerima temperature.
   Pisahkan menjadi dua predikat:
   - ADAPTIVE_THINKING_MODEL = fable-5, mythos-5, opus-5, opus-4-6, opus-4-7, opus-4-8, sonnet-5,
     sonnet-4-6  (dipakai untuk menyalakan thinking)
   - NO_SAMPLING_MODEL = fable-5, mythos-5, opus-5, opus-4-7, opus-4-8, sonnet-5
     (dipakai untuk MENDROP temperature — TANPA opus-4-6 dan sonnet-4-6)
   Perbaiki juga komentarnya. Tambahkan test bahwa sonnet-4-6 menerima temperature sekaligus
   thinking. Tanpa ini, menaikkan classifier ke sonnet-4-6 akan mendrop temperature: 0 secara
   diam-diam dan klasifikasi kehilangan determinisme tanpa error.
6. Tulis ulang apps/api/src/channels/channel-message.service.spec.ts. Wajib ada test yang
   membuktikan: kegagalan transien gateway BISA di-retry dan berhasil pada percobaan kedua, dan
   retry tidak menghasilkan baris pesan duplikat.

Batasan:
- Jangan mengubah orchestrator, classifier, atau PIC service; stage ini murni jalur channel.
- Jangan mengedit migration lama.

Exit criteria:
- Keempat gate hijau.
- Test bug (a) dan (b) ada dan lulus.

Laporkan di akhir: bentuk complete() yang baru, cara kedua bug ditutup beserta test yang
membuktikannya, apakah consumer outgoing dibuat, hasil 4 gate.
```

---

## Stage 8 — Dashboard & reporting

```text
Baca docs/REBUILD-PLAN.md lebih dulu (khususnya §3 dan Stage 8).
Kerjakan HANYA Stage 8. Stage 7 harus sudah selesai.

Tugas: sesuaikan dashboard dengan produk baru dan tambahkan halaman metrik.

Yang harus dikerjakan:
1. apps/web/src/pages/playground.tsx — dari chat multi-turn menjadi: tempel satu pesan,
   tampilkan kategori, PIC tujuan, dan preview auto-reply.
2. apps/web/src/pages/rules.tsx — tampilkan mapping kategori -> PIC dan registry PIC, bukan
   rule engine lama.
3. apps/web/src/pages/conversations.tsx — tambah kolom kategori, PIC, status auto-reply, status
   forward, dan flag manual-review.
4. apps/web/src/pages/settings.tsx — CRUD pic_contacts (kategori, nama, nomor WA, priority,
   active). INI CELAH NYATA: sampai sekarang TIDAK ADA mekanisme apa pun untuk menulis ke
   pic_contacts — PicRegistryService baca-saja, tidak ada controller, tidak ada CLI. Seed
   sementara dilakukan lewat SQL manual. Bangun endpoint admin (AdminGuard) + UI-nya di sini.
   Alasannya bukan kenyamanan: tabel risiko PRD mengkhawatirkan ketergantungan PIC tunggal, jadi
   staf non-teknis harus bisa mengganti nomor sendiri saat seseorang keluar atau cuti.
   Tambahkan juga pagar keselamatan: nomor berpola placeholder (mis. mengandung XXXX/YYYY, atau
   yang setelah dibersihkan non-digit tersisa < 8 digit) diperlakukan sebagai TIDAK AKTIF di
   PicRegistryService, sehingga forward gagal keras alih-alih mengirim ke nomor sembarang.
   Beri test untuk pagar itu.
5. Halaman baru apps/web/src/pages/reporting.tsx + entri di shell.tsx — metrik PRD bagian 7:
   waktu rata-rata pesan masuk sampai auto-reply terkirim, waktu rata-rata sampai ke PIC,
   distribusi kategori, dan persentase needs_manual_review sebagai proksi misrouted.
6. Endpoint pendukung di API bila perlu (mis. GET /api/v1/reporting/summary) dengan AdminGuard.

Batasan:
- Jangan mengubah pipeline pesan.
- Jangan menampilkan nomor WA lengkap pelanggan di UI tanpa masking.

Exit criteria:
- Keempat gate hijau, termasuk pnpm build untuk web.

Laporkan di akhir: halaman yang diubah/ditambah, endpoint baru, query metrik yang dipakai,
hasil 4 gate.
```

---

## Stage 9 — Dokumentasi, E2E smoke, PDP

```text
Baca docs/REBUILD-PLAN.md lebih dulu (khususnya §3 dan Stage 9).
Kerjakan HANYA Stage 9. Stage 8 harus sudah selesai.

Tugas: rapikan dokumentasi, buktikan alur nyata, dan catat kepatuhan data.

Yang harus dikerjakan:
0. PRASYARAT — migration 006 rekonsiliasi pic_contacts.
   Stage 3 mengamandemen 005 dengan asumsi belum ada database yang menerapkannya. Asumsi itu
   kedaluwarsa: DB dev integra_ai sudah menerapkan 005 versi ASLI, ledger schema_migrations
   mencatatnya selesai, sehingga 005 hasil amandemen tidak akan pernah dijalankan ulang.
   Bentuk nyata di DB dev sekarang: kolom priority TIDAK ADA, backup_wa_number MASIH ADA,
   dan constraint-nya pic_contacts_category_key = UNIQUE (category).
   Buat apps/api/migrations/006_pic_contacts_reconcile.sql yang membawa tabel ke bentuk final
   §2.5, dan yang menjadi NO-OP pada database segar yang sudah menerima 005 versi baru:
   - ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 100
   - DROP CONSTRAINT UNIQUE (category) bila ada — cari lewat pg_constraint berdasarkan kolomnya,
     jangan nama hardcoded
   - CREATE UNIQUE INDEX IF NOT EXISTS pada (category, wa_number)
   - DROP COLUMN IF EXISTS backup_wa_number
   - CREATE INDEX IF NOT EXISTS resolusi pada (category, priority) WHERE active
   JANGAN mengedit 005 lagi. JANGAN me-reset volume: DB dev berisi 18 percakapan, 213 pesan, dan
   2 dokumen knowledge.
   Uji tiga jalur: (a) database segar 001..006 bersih, (b) dijalankan dua kali tetap bersih,
   (c) database bershape 005-ASLI direkonsiliasi dengan benar — bangun kasus (c) dengan membuat
   database scratch lalu menerapkan bentuk lama secara manual. Verifikasi juga terhadap DB dev
   yang berjalan (make migrate), lalu tampilkan bentuk akhir tabelnya.
1. Tulis ulang README.md dan HANDOFF.md agar konsisten dengan arsitektur baru. Hapus klaim yang
   sudah tidak berlaku: persona customer service sales, workflow required field, business tool,
   capability gate RAG, dan konflik dokumentasi yang tercatat di HANDOFF.md bagian Gap #5.
   Perbarui juga rule/README.md, TODO.md, .env.example, dan docker-compose.yml bila perlu.
2. Susun prosedur smoke test E2E (dan jalankan bila service tersedia): signed webhook masuk ->
   klasifikasi -> auto-reply terkirim ke pengirim -> forward diterima PIC -> duplicate event
   tidak menghasilkan kiriman ganda -> worker di-restart di tengah proses -> migrasi dari
   database kosong. Catat hasilnya, termasuk yang tidak bisa dijalankan dan alasannya.
3. Tulis catatan kepatuhan data pribadi (UU PDP) di HANDOFF.md: data apa saja yang dikirim ke
   API Anthropic, kebijakan retensi, apakah zero-data-retention diaktifkan, dan perlakuan
   lampiran CV. Rekomendasi default: isi CV TIDAK dikirim ke LLM, hanya metadata lampiran.

Batasan:
- Jangan mengubah perilaku kode di stage ini kecuali untuk memperbaiki ketidaksesuaian yang
  terbukti dari smoke test — kalau ada, laporkan dulu.
- Jangan menulis credential atau nomor pelanggan ke dokumentasi.

Exit criteria:
- Dokumentasi konsisten dengan kode.
- Keempat gate hijau.

Laporkan di akhir: dokumen yang diperbarui, hasil tiap langkah smoke test (termasuk yang
di-skip beserta alasannya), dan isi ringkas catatan PDP.
```

---

## Stage 10 — Kontak PIC di balasan, JOB tanpa syarat CV

```text
Baca docs/REBUILD-PLAN.md lebih dulu (khususnya §2.3 hasil revisi, §2.4, §2.7, dan §3).
Kerjakan HANYA Stage 10.

Tugas: tiga perubahan perilaku yang diminta pemilik produk.

KEPUTUSAN YANG SUDAH DIAMBIL (jangan diubah, jangan ditawar ulang):
- Kelima kategori non-OTHERS menyertakan kontak PIC DI DALAM TEKS auto-reply. Pengirim menerima
  SATU pesan, bukan dua. Pengiriman kartu kontak terpisah DIHAPUS, termasuk untuk EXIM.
- JOB tidak lagi mensyaratkan CV. Semua urusan pekerjaan masuk JOB dan SELALU diteruskan.
- Balasan JOB wajib memuat https://career.integragroup-indonesia.com/career
- Ini menyimpang dari FR-05 dan FR-06 secara SENGAJA dan sudah disetujui. Jangan mengembalikannya
  ke bunyi PRD.

Yang harus dikerjakan:

1. rule/routing.yaml
   - JOB: hapus forward.requires_cv dan special_action REQUIRE_CV. JOB selalu forward.
   - Kelima kategori non-OTHERS: tandai bahwa balasannya menyertakan kontak PIC. Pakai field baru
     yang jelas, mis. include_pic_contact: true. OTHERS tetap false/absen.
   - Hapus contact_before_forward dan special_action SEND_PIC_CONTACT — mekanisme pesan terpisah
     sudah tidak ada.

2. apps/api/src/rules/rule-source-adapter.service.ts — ganti invariant lama dengan yang baru.
   HAPUS: "JOB must set forward.requires_cv and special_action REQUIRE_CV",
          "forward.requires_cv only applies to JOB",
          "EXIM must send the PIC contact before forwarding (FR-06)".
   TAMBAH: setiap kategori non-OTHERS wajib include_pic_contact: true; OTHERS wajib tidak.
   PERTAHANKAN yang lain apa adanya: OTHERS tanpa auto-reply, semua kategori wajib forward,
   must_not_promise wajib memuat price/stock/schedule/order_confirmation.
   Sesuaikan RULE_ACTIONS bila SEND_PIC_CONTACT/REQUIRE_CV menjadi tak terpakai.

3. rule/categories.yaml — perluas definisi JOB: lamaran kerja, pertanyaan lowongan, magang/
   internship, pertanyaan proses rekrutmen, pengiriman CV. Dengan atau tanpa lampiran. Pertahankan
   diskriminator JOB vs HR (pelamar versus karyawan yang sudah bekerja) dan tambahkan satu contoh
   magang.

4. rule/response-policy.yaml
   - JOB: teks utama ketiga bahasa memuat https://career.integragroup-indonesia.com/career
   - HAPUS blok no_cv milik JOB — sudah tidak terpakai.
   - TAMBAH blok template penyisipan kontak PIC per bahasa, mis. pic_contact_line dengan
     placeholder nama dan nomor. Ini yang ditempelkan ke akhir balasan.

5. apps/api/src/orchestrator/category-router.service.ts — buang gerbang CV; kembalikan
   include_pic_contact. JOB selalu forward.

6. apps/api/src/prompt/prompt.service.ts — buildAutoReply menerima PIC dan menempelkan baris
   kontak dari response-policy.yaml ke akhir balasan. PENTING: tempelkan secara DETERMINISTIK
   setelah model selesai, jangan menyuruh model menuliskan nomornya — model tidak boleh mengarang
   atau mengubah digit nomor telepon. Baris kontak juga tidak boleh memicu pelanggaran validator.

7. apps/api/src/orchestrator/orchestrator.service.ts — DeliveryPlan kehilangan leg pic_contact.
   Auto-reply kini membawa kontak. Sesuaikan bentuk ProcessResult.

8. apps/api/src/channels/channel-message.service.ts — hapus langkah 2 (kirim kartu kontak).
   Urutannya menjadi: catat kategorisasi, auto-reply, forward.

9. apps/api/src/pic/pic-forwarding.service.ts — hapus sendPicContact bila sudah tidak dipakai
   siapa pun. Jangan tinggalkan kode mati. Kind PIC_CONTACT di database boleh tetap ada di CHECK
   constraint; tidak perlu migration.

10. has_cv TETAP ADA di hasil klasifikasi sebagai informasi untuk tim Rekrutmen, dan tetap
    disebutkan di teks forward bila ada lampiran. Ia hanya tidak lagi menggerbangi apa pun.

11. Perbarui test yang terdampak: adapter (invariant baru), category-router, orchestrator
    (JOB selalu forward; kelima kategori membawa kontak; OTHERS tidak), prompt (kontak tertempel,
    nomor persis sama dengan input, tautan karier muncul di JOB ketiga bahasa), channel
    (tidak ada lagi leg pic_contact), pic-forwarding. Hapus test yang perilakunya memang hilang,
    sebutkan alasannya.

12. Perbarui README.md, HANDOFF.md, dan rule/README.md agar cocok dengan matriks §2.3 yang baru,
    termasuk catatan bahwa FR-05 dan FR-06 sengaja disimpangi.

Batasan:
- Jangan menyentuh lapisan LLM, classifier scope, migration, atau gateway client.
- Nomor PIC asli tidak boleh masuk repo atau test fixture.
- LARANGAN KERAS: jangan mengirim pesan WhatsApp nyata. Seluruh test memakai mock.

Exit criteria:
- pnpm rules:validate lolos dengan 5 source; routing.yaml yang mencoba memberi OTHERS kontak PIC
  atau menghilangkan kontak dari kategori lain HARUS ditolak schema.
- Keempat gate hijau.

Laporkan di akhir: bentuk akhir routing.yaml, invariant yang diganti, contoh teks balasan JOB dan
SALES ketiga bahasa lengkap dengan baris kontak, bukti nomor PIC ditempel deterministik (bukan
dihasilkan model), daftar test yang dihapus beserta alasannya, dan hasil 4 gate.
```
