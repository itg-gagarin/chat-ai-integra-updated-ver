# Smoke test E2E — ITG Assistant

Prosedur verifikasi alur nyata, beserta hasil eksekusi terakhir.

> **Batas keras.** `WA_GATEWAY_BASE_URL` di `.env` menunjuk gateway **produksi** dan
> `WA_GATEWAY_SERVICE_TOKEN` di sana asli. Satu request `POST /public/messages/send` mengirim pesan
> WhatsApp ke nomor sungguhan. Setiap langkah di bawah ditandai apakah ia dapat memicu kiriman.

## Ringkasan eksekusi — 2026-09-02

| # | Langkah | Bisa memicu kiriman | Hasil |
|---|---|---|---|
| 1 | Migrasi dari database kosong | tidak | **LULUS** |
| 2 | Migrasi dijalankan dua kali | tidak | **LULUS** |
| 3 | Rekonsiliasi database bentuk 005-asli | tidak | **LULUS** |
| 4 | Guard signature menolak request cacat | tidak | **LULUS** |
| 5 | Webhook bertanda tangan sah → intake | tidak (event duplikat) | **LULUS** |
| 6 | Duplicate event tidak menghasilkan kiriman ganda | tidak | **LULUS (parsial)** |
| 7 | Klasifikasi → auto-reply terkirim ke pengirim | **YA** | **DILEWATI** |
| 8 | Forward diterima PIC | **YA** | **DILEWATI** |
| 9 | Kontak PIC ikut di dalam teks balasan, nomornya persis | **YA** | **DILEWATI** |
| 10 | Restart worker di tengah proses | **YA** | **DILEWATI** |

Alasan setiap langkah yang dilewati ada di bagian [Yang belum dijalankan](#yang-belum-dijalankan).

---

## 1–3. Migrasi

```bash
# (a) database segar
createdb smoke_fresh && DATABASE_URL=<...smoke_fresh> pnpm db:migrate
# (b) jalankan lagi — harus "already applied" seluruhnya
DATABASE_URL=<...smoke_fresh> pnpm db:migrate
# (c) database bentuk 005-asli
createdb smoke_legacy
psql smoke_legacy -f apps/api/migrations/001_initial.sql   # ... 002, 003, 004
git show 6d86bcc:apps/api/migrations/005_pic_and_categorization.sql | psql smoke_legacy
psql smoke_legacy -c "INSERT INTO pic_contacts(category,name,wa_number,backup_wa_number)
                      VALUES ('SALES','Sales PIC','628000000001','628000000002');"
psql smoke_legacy -f apps/api/migrations/006_pic_contacts_reconcile.sql
```

**Hasil (a):** `001…006 applied`, bersih.
**Hasil (b):** keenamnya `already applied`. `006` di-replay langsung dua kali lagi (bypass ledger)
hanya menghasilkan NOTICE, nol error — dan tidak membuat index unik ganda.
**Hasil (c):** `UNIQUE (category)` terhapus, `backup_wa_number` terhapus setelah nomornya
dipromosikan menjadi baris kedua `Sales PIC (standby)` priority 110, index unik
`(category, wa_number)` dan index resolusi `(category, priority) WHERE active` terpasang.
Menyisipkan PIC ketiga pada kategori yang sama berhasil; nomor kembar dalam satu kategori ditolak.

**Database dev:** `make migrate` → `006` diterapkan. Bentuk akhir sesuai §2.5. Data utuh:
18 percakapan, 213 pesan, 2 dokumen knowledge.

## 4–6. Webhook, signature, dan idempotency

Skrip menandatangani payload dengan `HMAC-SHA256(WA_WEBHOOK_SECRET, rawBody)` dan mengirim
digest hex 64 karakter tanpa prefix melalui `x-webhook-signature`. Header `x-webhook-event`
dapat berisi tipe event seperti `message.received`; header timestamp tidak diperlukan.

**Agar aman, `data.message_id` yang dipakai adalah `external_message_id` yang SUDAH ADA di
database.**
Intake menabrak unique constraint, mengembalikan `duplicate: true`, dan **tidak pernah memasukkan
job ke antrean** — sehingga tidak ada jalur menuju gateway.

| Kasus | Diharapkan | Hasil |
|---|---|---|
| `Content-Type: text/plain` | 415 | 415 `Webhook Content-Type must be application/json` |
| tanpa header signature | 401 | 401 `Missing webhook signature` |
| signature salah | 401 | 401 `Invalid webhook signature` |
| format lama `sha256=<hex>` | 401 | 401 `Invalid webhook signature format` |
| event dashboard `x-webhook-event: test` dengan signature sah | 200 | 200 `{"status":"verified"}` |
| signature sah, event duplikat | 200 `duplicate:true` | 200 `{"accepted":true,"duplicate":true,...}` |
| replay sekali lagi | 200 `duplicate:true` | identik |

Bukti tidak ada efek samping sesudahnya:

```
integra:incoming-message:wait    = 0
integra:incoming-message:active  = 0
integra:incoming-message:delayed = 0
conversations = 18, conversation_messages = 213   (tidak berubah)
kontak baru dari nomor uji = 0, delivery_attempts 10 menit terakhir = 0
```

Langkah 6 **parsial**: yang terbukti adalah idempotency di sisi *intake* (event yang sama tidak
menghasilkan pesan atau job kedua). Idempotency di sisi *pengiriman* — bahwa satu pesan tidak
dikirim dua kali — sudah tercakup unit test (`channel-message.service.spec.ts`: 4 percobaan
berturut-turut menghasilkan tepat 1 baris outbound dan 1 kiriman), tetapi belum diverifikasi
end-to-end terhadap gateway.

> **Diperbarui 2026-09-03 (Stage 10).** Pengiriman kartu kontak terpisah sudah dihapus; kontak PIC
> kini ada di dalam teks auto-reply kelima kategori non-OTHERS, dan JOB diteruskan tanpa syarat
> CV. Langkah 9 diubah dari "urutan kontak sebelum forward" menjadi "isi kontak di dalam balasan".

---

## Yang belum dijalankan

Langkah 7–10 semuanya berakhir pada `POST /public/messages/send` ke gateway produksi.
Menjalankannya berarti mengirim WhatsApp ke nomor sungguhan, yang dilarang tanpa persetujuan
eksplisit dan tanpa nomor tujuan milik tim sendiri (REBUILD-PLAN §2.7). Selain itu **registry PIC
masih kosong**, sehingga langkah 8 dan 9 belum punya tujuan yang sah.

Prasyarat sebelum langkah 7–10 dijalankan:

1. Persetujuan eksplisit pemilik sistem.
2. Nomor pengirim uji **milik tim**, bukan nomor pelanggan.
3. Registry PIC diisi nomor tim (Settings → PIC registry), sekurangnya untuk kategori yang diuji.
4. Bucket `MINIO_BUCKET_FORWARDS` sudah ada dan bisa ditulis (uji langkah 8 dengan lampiran).

### Prosedur langkah 7–10 (siap jalan)

```bash
# 7. Klasifikasi → auto-reply
#    Kirim webhook `message.received` bertanda tangan dengan data.message_id BARU dan
#    data.customer_phone = nomor tim.
#    Verifikasi: nomor tim menerima TEPAT SATU balasan. Sejak 2026-09-02 kontak PIC ada di dalam
#    teks balasan itu, jadi dua pesan ke pengirim adalah kegagalan, bukan keberhasilan.
psql -c "SELECT category,confidence,auto_reply_status,forward_status,needs_manual_review
         FROM message_categorizations ORDER BY classified_at DESC LIMIT 1;"
psql -c "SELECT kind,status,response_code FROM delivery_attempts
         WHERE idempotency_key LIKE 'reply-%' ORDER BY attempted_at DESC LIMIT 1;"
#    Tidak boleh ada baris kind PIC_CONTACT sama sekali:
psql -c "SELECT count(*) FROM delivery_attempts WHERE kind='PIC_CONTACT'
         AND attempted_at > now() - interval '1 hour';"               -- harus 0

# 8. Forward ke PIC — kirim pesan SALES, verifikasi nomor PIC menerima blok
#    "[SALES] Pesan diteruskan …" berisi ringkasan dan isi asli.
#    Ulangi dengan lampiran PDF untuk menguji jalur MinIO (kategori JOB, has_cv=true):
#    tautan dalam pesan harus mengarah ke MinIO, BUKAN ke host gateway.
#    Ulangi sekali lagi TANPA lampiran: JOB tetap harus diteruskan (FR-05 dicabut).

# 9. Kontak PIC di dalam balasan — periksa pada perangkat penerima, bukan hanya di database.
#    a. Balasan memuat nama dan nomor PIC persis seperti di Settings → PIC registry.
#       Bandingkan digit per digit; nomor ditempel sistem, bukan ditulis model.
#    b. Balasan JOB memuat https://career.integragroup-indonesia.com/career utuh.
#    c. Balasan OTHERS tidak ada sama sekali (kalau others_auto_ack masih false).
psql -c "SELECT content->>'text' FROM conversation_messages
         WHERE direction='OUTBOUND' ORDER BY created_at DESC LIMIT 1;"
psql -c "SELECT name, wa_number FROM pic_contacts WHERE active ORDER BY category, priority;"

# 10. Restart worker di tengah proses
docker compose restart worker      # saat job sedang berjalan
#     BullMQ mengulang job (attempts: 4). Verifikasi TIDAK ada duplikat:
psql -c "SELECT count(*) FROM conversation_messages
         WHERE external_message_id = 'reply-<inbound_id>';"          -- harus 1
psql -c "SELECT idempotency_key,kind,count(*) FROM delivery_attempts
         GROUP BY 1,2 HAVING count(*) > 1;"                           -- harus kosong
```

### Cara menjalankan tanpa risiko sama sekali

Arahkan satu instance terpisah ke gateway tiruan, jangan ke produksi:

```bash
# .env.smoke — salin .env lalu ganti:
WA_GATEWAY_BASE_URL=http://localhost:4010/api/v1
WA_GATEWAY_SERVICE_TOKEN=stub
WHATSAPP_PHONE_NUMBER_ID=stub-phone-number-id
DATABASE_URL=<database scratch>

make up ENV_FILE=.env.smoke
```

Gateway tiruan cukup menjawab `POST /public/messages/send` dengan
`201 {"success":true,"data":{"message_id":"stub-<n>"}}` dan mencatat setiap body yang diterima.
Dengan begitu langkah 7–10 dapat diverifikasi seluruhnya, termasuk urutan kontak-sebelum-forward
dan perilaku retry, tanpa satu pun pesan nyata terkirim. Ini cara yang direkomendasikan untuk
menutup sisa smoke test sebelum uji produksi yang sesungguhnya.
