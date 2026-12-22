# Rule Editor — kebijakan bisnis yang bisa diubah dari dashboard

Sebelum ini, mengubah satu kalimat balasan otomatis berarti: edit YAML → commit → review → deploy.
Yang memiliki kalimat itu adalah tim Sales, HR, dan Rekrutmen — bukan engineer. Rule Editor
memindahkan bagian yang memang milik mereka ke dashboard, dan **mengunci sisanya di server**.

Halaman: **Aturan Balasan & Rute** (`/rules`).

---

## 1. Apa yang bisa dan tidak bisa diubah

### Bisa diubah lewat formulir

| Bagian | Isi |
|---|---|
| **Daftar kategori** | tambah kategori (kode + nama), ganti nama, arsipkan/pulihkan, atau hapus dari draft selama belum pernah dipublikasikan |
| **Perilaku tiap kategori** | balas otomatis atau diam, balasan ditulis AI atau dikirim persis seperti teksnya (`reply_mode` `ai`/`exact`), sertakan kontak PIC, teruskan atau simpan di dashboard saja |
| **Kategori** | ringkasan tiap kategori, daftar "termasuk"/"tidak termasuk", contoh pesan, pasangan yang sering tertukar, bidang & konteks usaha, aturan arah/pembelian/riwayat/keyakinan |
| **Kosakata classifier** | penjelasan enam alasan `OTHERS`, penjelasan lima label peringatan, dan aturan kapan sebuah pesan dihitung komplain — daftar alasan dan labelnya sendiri dikunci di kode |
| **Tujuan PIC** | kategori pesan → **tim PIC mana** yang menerima |
| **Balasan otomatis** | nada bicara, teks balasan yang disetujui dalam `id`/`en`/`zh`, baris kontak PIC, batas kalimat, batas karakter, izin emoji, nada untuk pesan komplain |
| **Aturan isi balasan** | `must_not_promise`, `must_not_contain`, `must_convey` — ketiga daftar yang dibacakan ke model apa adanya. Bisa ditambah; empat janji inti tidak bisa dihapus, dan tujuh larangan di `ALWAYS_FORBIDDEN_IN_REPLIES` tetap berlaku di luar daftar ini |
| **Dua balasan Lain-lain** | teks penolakan barang di luar lini, dan teks permintaan keterangan untuk berkas tanpa caption — keduanya dalam `id`/`en`/`zh` |
| **Kebutuhan Penjualan** | sakelar intake, batas giliran dan batas waktu, kalimat tiap pertanyaan checklist, empat kalimat pengantar dan penutup, aturan pemilihan checklist |
| **Kalau AI ragu** | satu sakelar: `others_auto_ack` |

### Tidak bisa diubah — dikunci di server

| Yang dikunci | Kenapa |
|---|---|
| `SALES`, `HR`, `OTHERS` **selalu** diteruskan dan tidak bisa diarsipkan | kode bergantung padanya: intake, laporan pelanggaran, dan tempat jatuhnya pesan yang tidak terbaca |
| Kategori yang penerusannya dimatikan tetap meneruskan pesan berlabel peringatan, komplain, lampiran, atau yang gagal diklasifikasi | tidak ada pesan penting yang boleh hilang; sisanya tersimpan sebagai `WITHHELD` dan bisa diteruskan manual |
| `SALES` **selalu** membalas otomatis; laporan pelanggaran selalu dijawab walau balasan `HR` dimatikan | pertanyaan intake dikirim lewat balasan itu |
| Kontak PIC hanya bisa disertakan bila kategori membalas **dan** meneruskan | pelanggan tidak boleh diberi kontak orang yang tidak tahu ada pesan |
| Kode kategori permanen, tidak boleh berawalan kategori lain + `_`, dan tidak boleh `GENERAL`/`UNKNOWN`/`ALL`/`NONE`/`UNCLASSIFIED` | tim PIC dikenali dari awalan kodenya: `SALES_DOORS` milik `SALES` |
| `OTHERS` **tidak pernah** membalas otomatis dan **tidak pernah** mengirim kontak PIC lewat routing | FR-07 |
| `OTHERS` dengan alasan `spam`, `greeting`, `admin`, `unclear` **tidak pernah** dibalas | membalas spam menandakan nomor ini aktif; membalas pesan yang tidak terbaca berarti menebak |
| Penolakan hanya dikirim saat keyakinan **tinggi** | calon pembeli yang salah ditolak tidak pernah kembali, dan tidak ada yang tahu |
| Pihak luar yang menanyakan karyawan tertentu: tanpa balasan, tanpa nomor, tetap diteruskan ke HR | perlindungan data karyawan |
| Balasan tidak pernah boleh menawarkan refund, mengaku salah, membenarkan kekeliruan invoice, menyebut tanggal tindak lanjut, menyatakan minat atas penawaran vendor, membocorkan data orang yang disebut, atau meminta pengirim mengulang pesannya | `ALWAYS_FORBIDDEN_IN_REPLIES`, di kode, bukan di YAML |
| Semua cabang fallback tetap `OTHERS` · `needs_manual_review=true` · `auto_reply=false` · `forward=true` | jaminan "pesan tidak pernah dibuang" |
| `pic_contact_line` wajib memuat `{name}` **dan** `{number}` | nomor diisi sistem; model tidak pernah menulis digit telepon |
| Balasan `JOB` wajib memuat tautan karier di ketiga bahasa | tautan itu adalah isi balasan JOB |
| `must_not_promise` wajib memuat `price`, `stock_availability`, `delivery_schedule`, `order_confirmation` | batas hukum/komersial dari PRD |
| PIC tetap sekuensial menurut `priority`, tidak pernah broadcast | satu tujuan per pesan |
| Daftar nama & nomor PIC | dikelola di **Settings**, database-backed, sengaja dipisah dari editor ini |

Penguncian berlapis dua dan keduanya berdiri sendiri:

1. **Whitelist field** (`rule-policy.editable.ts`) — patch disalin field demi field. Field yang
   tidak disebut di sana tidak pernah menyentuh dokumen, apa pun isi request body. Mengirim
   `{"routing":{"rules":[{"auto_reply":false}]}}` bukan error; field itu hanya tidak dibaca.
2. **Schema** (`rule-policy.schema.ts`) — seluruh snapshot divalidasi ulang sebelum disimpan
   **dan** sebelum masuk runtime. Ini schema yang sama persis yang memvalidasi `rule/*.yaml`,
   bukan salinannya. Dokumen yang masuk lewat jalur lain — `UPDATE` manual, restore backup —
   tetap harus lolos.

---

## 2. Peran (RBAC)

Ditegakkan di server oleh `RolesGuard`. Dashboard menyembunyikan tombol sebagai kesopanan, bukan
sebagai kontrol — `curl` dengan token `VIEWER` mendapat 403 yang sama.

| Aksi | `VIEWER` | `ANALYST` | `KNOWLEDGE_EDITOR` | `RULE_EDITOR` | `SUPER_ADMIN` |
|---|:--:|:--:|:--:|:--:|:--:|
| Lihat kebijakan, versi, audit | ✅ | ✅ | ✅ | ✅ | ✅ |
| Buat / simpan / buang draft | ❌ | ❌ | ❌ | ✅ | ✅ |
| Periksa (validate) draft | ❌ | ❌ | ❌ | ✅ | ✅ |
| Simulasi draft | ❌ | ❌ | ❌ | ✅ | ✅ |
| **Publikasikan** | ❌ | ❌ | ❌ | ❌ | ✅ |
| **Rollback** | ❌ | ❌ | ❌ | ❌ | ✅ |
| **Reload dari YAML** | ❌ | ❌ | ❌ | ❌ | ✅ |

**`x-service-token` tidak pernah bisa menulis.** `AdminGuard` menerima token itu untuk worker,
tetapi tanpa menghasilkan identitas orang; `RolesGuard` menolak setiap handler ber-`@Roles` yang
tidak punya principal. Proses latar belakang tidak boleh mengubah kalimat yang diterima pelanggan.

> **Perubahan perilaku:** `POST /api/v1/rules/reload` dulu bisa dipanggil oleh semua peran admin
> dan oleh service token. Sekarang **`SUPER_ADMIN` saja**. Worker tidak pernah memanggilnya, jadi
> tidak ada jalur produksi yang terputus.

---

## 3. Siklus hidup

```
                    ┌──────────────────────────────────────────────┐
   (belum ada)      │  rule/*.yaml  ← bootstrap default            │
                    └──────────────────────┬───────────────────────┘
                                           │ Buat draft baru  (RULE_EDITOR)
                                           │ — dari kebijakan aktif, dari versi lama,
                                           │   atau dari berkas YAML (`from_yaml`, §5)
                                           ▼
        ┌────────────────────────────────────────────────────────┐
        │  DRAFT  v(n)   disimpan di rule_policy_versions         │
        │  simpan · periksa · simulasi — belum menyentuh runtime  │
        └───────────┬──────────────────────────┬─────────────────┘
                    │ Publikasikan             │ Buang
                    │ (SUPER_ADMIN)            ▼
                    ▼                       ARCHIVED
        ┌────────────────────────────┐
        │  PUBLISHED  v(n)           │  ← tepat satu baris, dijamin partial unique index
        │  runtime reload → aktif    │
        └───────────┬────────────────┘
                    │ Publikasikan v(n+1)  ·  atau  Rollback ke v(k)
                    ▼
                 ARCHIVED
```

**Satu draft terbuka pada satu waktu.** Membuat draft kedua ditolak `409`, supaya dua editor tidak
bekerja pada dua salinan yang diam-diam berbeda.

**Draft selalu berangkat dari sesuatu yang sudah valid** — kebijakan yang sedang tayang, atau versi
lama yang ditunjuk lewat `from_version`. Tidak pernah dari dokumen kosong.

**Simpan = validasi.** Patch yang melanggar aturan terkunci dibalas `400` beserta daftar field yang
bermasalah, dan **tidak ditulis**. Draft yang tersimpan di database selalu draft yang, pada prinsipnya,
bisa dipublikasikan.

**Publikasi = arsipkan yang lama + promosikan draft, dalam satu transaksi**, lalu
`RuleRegistryService.reload()`. Reload itu adalah pemanggilan yang sama persis dengan yang
dijalankan `onModuleInit` saat proses start — jadi "apakah ini langsung berlaku?" dan "apakah ini
bertahan setelah restart?" punya satu jawaban, bukan dua.

---

## 4. Rollback

Rollback **tidak menghidupkan kembali baris lama**. Ia menyalin isi versi tujuan menjadi
**versi baru** dan mempublikasikannya:

```
v1 PUBLISHED  →  v2 PUBLISHED  →  rollback ke v1  →  v3 PUBLISHED (rolled_back_from = 1)
   ARCHIVED       ARCHIVED                             isi = isi v1
```

Konsekuensinya riwayat bersifat *append-only*: "kebijakan apa yang tayang pukul 14:00 Selasa lalu"
punya satu jawaban selamanya, dan rollback itu sendiri adalah peristiwa yang terlihat, bernomor,
dan tercatat di audit log.

Rollback ditolak bila:

- versi tujuan sudah aktif (`409`),
- masih ada draft terbuka (`409`) — selesaikan dulu, supaya urutan versi tidak membingungkan,
- isi versi tujuan tidak lagi lolos validasi (`400`) — mis. schema diperketat setelah versi itu dibuat.

**Kembali ke YAML sepenuhnya:** publikasikan draft baru (yang disalin dari versi pertama yang masih
memuat isi YAML), atau hapus baris `PUBLISHED` di database dan reload. Tidak ada jalur "un-publish"
lewat API — menghapus kebijakan aktif adalah tindakan operator, bukan satu klik di dashboard.

---

## 5. YAML sebagai fallback

`rule/*.yaml` tetap **sumber default (bootstrap)**, bukan sekadar contoh.

Urutan pemuatan pada **setiap** `reload()` — start, reload manual, dan publish:

1. Muat dan validasi kelima YAML. Selalu. Tanpa syarat.
2. Sinkronkan ke `rule_sources` / `compiled_rules` seperti sebelumnya.
3. Bila ada baris `PUBLISHED` di `rule_policy_versions`, validasi + kompilasi snapshot-nya, lalu
   **timpa empat dokumen** yang dimilikinya: `categories`, `routing`, `response_policy`, `fallback`.
4. Aktifkan: `rules`, `sources`, dan `policies` di-assign berurutan tanpa `await` di antaranya,
   jadi tidak ada request yang bisa melihat kebijakan setengah jadi.

Yang mengikuti dari urutan itu:

- **Belum pernah publish → YAML yang jalan.** Instalasi baru bekerja tanpa perlu menyentuh editor.
- **`pic.yaml` tidak pernah ditimpa.** Snapshot memang tidak membawa PIC, dan langkah 1 selalu jalan,
  jadi fallback `pic.yaml` tetap ada meski kebijakan database sedang aktif.
- **Kebijakan aktif yang rusak tidak menjatuhkan API.** Bila baris `PUBLISHED` gagal validasi —
  di-`UPDATE` manual, restore backup dari schema lama — runtime tetap jalan di atas YAML dan
  melaporkan alasannya di `activePolicy().degraded_reason`, yang muncul sebagai spanduk merah di
  dashboard. Berjalan dengan default yang benar lebih baik daripada berhenti.
- **Database tidak terjangkau saat start → YAML.** Dibaca lewat `findPublishedOrNull()`.
- **Reload dari YAML tidak meng-un-publish apa pun.** Kebijakan `PUBLISHED` tetap menang setelahnya.

### Membawa perubahan YAML ke runtime yang sudah punya kebijakan terbit

Karena kebijakan `PUBLISHED` menimpa YAML sepenuhnya, perubahan aturan yang dikirim lewat
repositori **tidak akan aktif dengan sendirinya**. Menekan "Buat draf perubahan" pun tidak cukup:
draft biasa disalin dari kebijakan yang sedang aktif, sehingga hasilnya kembaran versi lama dengan
nomor baru — hash dokumennya sama persis, dan itu cara tercepat mengenalinya.

Jalurnya adalah **"Ambil dari berkas aturan"** pada bilah draft, atau `POST /rules/policy/drafts`
dengan `{ "from_yaml": true }`:

1. Draft baru dibuat dari `rule/*.yaml` apa adanya, lewat validasi yang sama dengan draft lain.
2. Tinjau di tab **Uji Coba** sebelum diterapkan.
3. `SUPER_ADMIN` menerapkannya seperti biasa. Riwayat tetap hanya bertambah.

Dua hal yang perlu disadari sebelum menekannya:

- **Isinya menggantikan, bukan menggabung.** Apa pun yang pernah diketik di dashboard dan tidak ada
  di berkas akan hilang begitu draft diterapkan. Karena itu ada dialog konfirmasi.
- **Bagian yang tidak dimiliki formulir hanya bisa masuk lewat jalur ini** — misalnya
  `others_replies` (alasan `OTHERS` mana yang boleh dibalas) dan daftar field checklist intake.
  Mengetik ulang di dashboard tidak akan pernah membawanya.

Jejak audit membedakan keduanya: `seeded_from: 'YAML_FILES'` untuk jalur ini, `DATABASE` atau
`VERSION` untuk draft biasa.

---

## 6. Simulasi: dua mode, dan bedanya jujur

| Mode | Kapan | Apa yang dijalankan |
|---|---|---|
| **Klasifikasi AI** | pengguna tidak memilih kategori | Classifier yang sebenarnya, dengan **definisi kategori dari draft** di system prompt. Hasil bisa berbeda antar percobaan, persis seperti produksi. |
| **Pratinjau kebijakan** | pengguna memilih kategori sendiri; atau AI tidak tersedia/gagal | Tidak ada AI sama sekali. Menampilkan bagian yang deterministik: balas atau tidak, tim tujuan, teks yang disetujui, baris kontak PIC. |

Mode selalu ditampilkan eksplisit di hasil (`mode`, `mode_reason_id`, `mode_reason_en`).
**Tidak ada pencocokan kata kunci di mana pun** — menebak kategori dari kata kunci lalu
menampilkannya seolah hasil AI akan mengajari editor perilaku yang tidak dimiliki sistem.

Bila provider AI gagal, hasilnya turun ke pratinjau kebijakan dengan alasan yang disebutkan
(`"Klasifikasi AI gagal (provider timeout)"`), bukan `OTHERS` diam-diam.

### Tiga hal yang harus dipilih sendiri pada mode pratinjau

Sejak pembaruan 2026-09, kategori saja tidak cukup untuk menentukan apa yang diterima pengirim:

- **Alasan `OTHERS`** — hanya `out_of_scope` dan `media_no_caption` yang dibalas, dan penolakan
  butuh keyakinan tinggi. Tanpa memilih alasannya, pratinjau tidak bisa menunjukkan penolakan.
- **Menanyakan karyawan tertentu** — satu-satunya keadaan di mana kategori yang biasanya membalas
  justru tidak mengirim apa pun.
- **Tingkat keyakinan** — membedakan penolakan yang dikirim dari yang sengaja didiamkan.

### Pesan SALES dikumpulkan dulu

Untuk kategori `SALES`, hasil di bawah menggambarkan keadaan **saat penyerahan ke PIC**, bukan
balasan pertama. Pratinjau menampilkan kotak tersendiri berisi pertanyaan pertama yang benar-benar
dikirim, dan mengingatkan bahwa belum ada apa pun yang diteruskan sampai intake selesai. Isi
checklist-nya diambil dari `rule/sales-intake.yaml` yang berlaku sekarang, bukan dari draft, karena
berkas itu memang tidak ikut dalam snapshot kebijakan.

Sebuah test membandingkan keputusan simulator dengan `CategoryRouterService` yang sebenarnya untuk
sepuluh keadaan sekaligus. Keduanya implementasi terpisah — simulator membaca draft, router membaca
kebijakan aktif — dan justru begitulah keduanya pernah melenceng: simulator masih memperagakan
perilaku lama lama setelah router berubah.

Baris kontak PIC di pratinjau memakai **contoh** (`Nama PIC` / `+62 812-0000-0000`); nama dan nomor
sungguhan diambil dari Settings saat pesan asli dikirim.

---

## 7. API

Semua di bawah `/api/v1/rules`. Kolom peran adalah yang minimum.

| Method | Path | Peran | Keterangan |
|---|---|---|---|
| `GET` | `/rules/policy` | semua admin | ringkasan: status aktif, nilai formulir, default YAML, draft, daftar kunci, riwayat |
| `GET` | `/rules/policy/versions?limit=` | semua admin | riwayat versi (tanpa dokumen) |
| `GET` | `/rules/policy/versions/:version` | semua admin | satu versi + nilai formulir + hasil validasi |
| `GET` | `/rules/policy/audit?limit=&version=` | semua admin | jejak audit |
| `POST` | `/rules/policy/drafts` | `RULE_EDITOR` | `{ note?, from_version?, from_yaml? }` → draft baru |
| `POST` | `/rules/policy/versions/:version/save` | `RULE_EDITOR` | `{ policy, note? }` → simpan draft |
| `POST` | `/rules/policy/versions/:version/validate` | `RULE_EDITOR` | `{ valid, issues[] }` |
| `POST` | `/rules/policy/versions/:version/simulate` | `RULE_EDITOR` | `{ message, category?, language?, has_cv? }` |
| `POST` | `/rules/policy/versions/:version/discard` | `RULE_EDITOR` | buang draft (jadi `ARCHIVED`) |
| `POST` | `/rules/policy/versions/:version/publish` | `SUPER_ADMIN` | promosikan + aktifkan |
| `POST` | `/rules/policy/versions/:version/rollback` | `SUPER_ADMIN` | salin versi ini menjadi versi baru, lalu publish |
| `POST` | `/rules/reload` | `SUPER_ADMIN` | muat ulang `rule/*.yaml` |

Endpoint lama tidak berubah bentuknya: `GET /rules`, `GET /rules/sources`,
`GET /rules/:id`, `GET /rules/:id/versions`, `POST /rules/simulate`, `POST /rules/validate-source`.
`GET /rules` dan `GET /rules/sources` kini juga menyertakan `active_policy`.

Bentuk error:

- **`400`** — kebijakan melanggar aturan terkunci. Body memuat `issues: [{ document, path, message }]`
  yang dipetakan langsung ke input di formulir.
- **`403`** — peran tidak berwenang, atau service token mencoba menulis. Pesan menyebut peran yang
  dibutuhkan.
- **`409`** — draft ganda, mengubah versi non-draft, mempublikasikan yang bukan draft, rollback ke
  versi yang sudah aktif.
- **`404`** — versi tidak ada.

---

## 8. Database

Migration: `apps/api/migrations/007_rule_policy_versions.sql`.

**`rule_policy_versions`** — satu baris per versi kebijakan.

- `version` `integer UNIQUE`, dari `rule_policy_version_seq`, monoton dan tidak pernah dipakai ulang.
- `status` `DRAFT` / `PUBLISHED` / `ARCHIVED`.
- `categories`, `routing`, `response_policy`, `fallback` — empat `jsonb`, satu snapshot utuh.
  Kebijakan tidak pernah tayang setengah-setengah.
- `document_hash` — sha256 isi kebijakan **tanpa** stempel versi, jadi dua versi berisi sama
  menghasilkan hash sama. Ini yang membuat "publish ini tidak mengubah apa pun" bisa dijawab.
- `rolled_back_from` → `version` yang disalin.
- Metadata pembuat & publisher, referensi ke `admin_users`.

```sql
CREATE UNIQUE INDEX rule_policy_versions_single_published
  ON rule_policy_versions (status) WHERE status = 'PUBLISHED';
```

Inilah yang membuat "kebijakan yang sedang aktif" menjadi **lookup, bukan pilihan**. Dua publish
yang berlomba: satu gagal di sini, bukan dua-duanya menang.

**`rule_policy_audit_log`** — satu baris per peristiwa (`CREATE_DRAFT`, `SAVE_DRAFT`,
`VALIDATE_DRAFT`, `SIMULATE_DRAFT`, `DISCARD_DRAFT`, `PUBLISH`, `ROLLBACK`, `ARCHIVE`,
`YAML_RELOAD`), dengan aktor, peran, dan `metadata` per aksi (dokumen yang berubah, jumlah masalah
validasi, versi sebelumnya, sumber rollback). Terpisah dari tabel versi karena satu versi
mengumpulkan banyak peristiwa dan jejaknya harus bertahan ketika versinya diarsipkan.

**YAML tidak pernah ditulis dari HTTP.** Tidak ada endpoint yang menyentuh `rule/*.yaml`.

---

### Kategori sebagai data (migration 029)

`message_categories` hanya menyimpan **identitas**: `code`, `label`, dan `first_published_at`. Semua yang
mengubah perilaku tetap di kebijakan berversi, supaya tetap lewat Draft, Publish, dan Rollback.

- `pic_contacts`, `message_categorizations`, dan `label_corrections` merujuk tabel ini lewat foreign key;
  `admin_users.departments` (array) dijaga trigger.
- Menyimpan draft mendaftarkan kategori barunya, jadi PIC dan akun bisa disiapkan **sebelum** publish.
- Setiap versi divalidasi terhadap daftar kategorinya sendiri, jadi versi lama tetap bisa di-rollback.
  Pesan lama dengan kategori yang tidak ada di versi itu tetap diteruskan ke timnya, tanpa balasan.
- `GET /api/v1/categories` memberi kode, nama, dan status (`live`, `draft`, `retired`) ke seluruh dashboard.
- Belum ada syarat jumlah pesan uji sebelum publish. Uji kategori baru di Simulate lebih dulu.

---

## 9. Menjalankan

```bash
pnpm --filter @integra/api db:migrate
```

```bash
pnpm rules:validate                 # 5 source, 6 executable rule
pnpm --filter @integra/api test     # termasuk seluruh suite rule policy
pnpm build
```

Setelah migration, halaman **Aturan Balasan & Rute** menampilkan `Aktif: bawaan YAML` sampai
publikasi pertama.
