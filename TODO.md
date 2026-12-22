# TODO — ITG Assistant

Status pekerjaan setelah rebuild Stage 0–9. Rencana induk dan kontrak data ada di
[`docs/REBUILD-PLAN.md`](docs/REBUILD-PLAN.md).

> Rencana pembangunan produk v1 (orkestrator percakapan multi-turn, workflow, business tool)
> sudah tidak berlaku dan dihapus dari dokumen ini. Versi lengkapnya tetap ada di riwayat git
> bila perlu dirujuk: `git show 79adc57:TODO.md`.

## Selesai

| Stage | Isi |
|---|---|
| 1 | Chat + klasifikasi ke Anthropic; embedding tetap OpenRouter (`ChatProvider` / `EmbeddingProvider`) |
| 2 | Kontrak `MESSAGE_CATEGORIES` dkk. + migration `005` |
| 3 | Rule source v2: `categories`, `routing`, `pic`, `response-policy`, `fallback` |
| 4 | Classifier 6 kategori, structured output, `has_cv` dari metadata |
| 5 | PIC registry + forwarding + idempotency per jenis kiriman |
| 6 | Orchestrator sekali jalan, `buildAutoReply()`, output validator v2 |
| 7 | Cutover channel + worker; retry outbound dan duplikasi baris ASSISTANT ditutup |
| 8 | Dashboard: playground, category routing, conversations, PIC CRUD, reporting |
| 9 | Migration `006` rekonsiliasi, dokumentasi, prosedur smoke test, catatan PDP |
| 10 | Kontak PIC di dalam teks balasan (FR-06 diubah), JOB tanpa syarat CV (FR-05 dicabut), tautan karier wajib di balasan JOB |
| 11 | Pembaruan aturan 2026-09-24 **tahap 1**: enam alasan `OTHERS` + penolakan barang di luar lini, vendor jasa HR ke HR, lima label peringatan, privasi karyawan, larangan balasan baru + nada komplain, em dash dihapus validator, berkas tanpa caption, `has_cv` dari nama berkas saja, jeda baca 25 detik, riwayat per nomor, lima perbaikan kata kunci desk produk |

## Pembaruan aturan 2026-09-24 — tahap berikutnya

**Tahap 2 — intake SALES (selesai 2026-09-25).** `rule/sales-intake.yaml` + `SalesIntakeService`
(ekstraksi field, keputusan bertanya/handover, ringkasan PIC) + `ConversationSessionService`
(status `INTAKE`/`HANDED_OVER`, state di `conversations.conversation_state`, pemindahan pesan
saat pembeli ganti topik) + penyapu 6 jam/24 jam di antrean `maintenance` + tampilan intake di
halaman percakapan dan playground. Migration `012` untuk index penyapu.

Belum dikerjakan dari tahap 2: bank pertanyaan belum bisa diedit dari dashboard — `sales-intake.yaml`
sengaja tidak masuk snapshot kebijakan, jadi perubahannya lewat repositori lalu reload.

**Tahap 3 — menunggu pihak lain.** Tanpa balasan otomatis di grup chat kecuali nomor bisnis
ditandai atau dikutip, dan bot diam 24 jam setelah staf membalas: keduanya butuh field baru dari
gateway WA (`isGroup`, `participant`, `mentionedJids`, `quotedMessage`, event pesan keluar).
Batas satu balasan per 24 jam untuk non-SALES ditunda, menunggu kajian ulang.

## Prasyarat go-live — memblokir

1. **Isi registry PIC.** Nomor asli + backup per kategori lewat **Settings → PIC registry**.
   Tanpa ini tidak ada pesan yang diteruskan (placeholder dianggap tidak aktif).
2. **Aktifkan zero-data-retention Anthropic** atau tandatangani DPA setara. Lihat HANDOFF.md
   bagian kepatuhan.
3. **Hubungkan Gmail pengirim** untuk forward PIC lewat email: buat OAuth client Google (consent
   screen "Internal", tipe Web application), isi `GOOGLE_OAUTH_*` di `.env` produksi, lalu klik **Hubungkan Gmail** di Settings dan pastikan setiap PIC punya
   email. (Bucket `MINIO_BUCKET_FORWARDS` tidak dipakai lagi sejak 2026-10-22.)
4. **Tetapkan masa simpan `conversation_messages`.**
5. **Pemberitahuan ke pengirim** bahwa pesannya diproses layanan AI pihak ketiga.
6. **Smoke test E2E terhadap gateway sungguhan**, dengan nomor tujuan milik tim sendiri dan
   setelah persetujuan eksplisit. Prosedurnya ada di `docs/SMOKE-TEST.md`.
   Yang wajib diperiksa mata sejak Stage 10: pengirim menerima **satu** pesan (bukan dua), dan
   nomor PIC di dalamnya sama digit-per-digit dengan isi Settings → PIC registry.

## Belum diverifikasi

- Prompt caching: tata letak sudah benar dan diuji stabil, tetapi
  `usage.cache_read_input_tokens` baru bisa dibaca setelah traffic nyata.
- Apakah `mediaUrl` gateway butuh `DEVICE_TOKEN`. Desain tidak bergantung pada jawabannya.
- Akurasi klasifikasi nyata, terutama `SUPPLIER` vs `SALES`. Naikkan
  `ANTHROPIC_CLASSIFIER_MODEL` ke `claude-sonnet-5` hanya bila evaluasi menunjukkan Haiku kurang.

## Rapikan kapan saja

- Hapus kind policy v1 (`GLOBAL_POLICY`, `PROMPT_POLICY`, `RETRIEVAL_POLICY`,
  `CLASSIFIER_POLICY`) dari union `RuleSourceMetadata['kind']` dan aksi rule v1 dari
  `RULE_ACTIONS` — tidak ada lagi yang memancarkannya.
- Halaman dashboard yang masih `Placeholder`: Prompts, Tools, AI Models, Human Handoff,
  Usage & Costs, Logs. "Tools" dan "Human Handoff" sudah tidak punya padanan di produk baru dan
  sebaiknya dihapus dari navigasi, bukan diisi.
- `apps/web` bundle > 500 kB; kandidat code splitting.
- Halaman Overview masih memakai data ilustratif; arahkan ke `/api/v1/reporting/summary`.
