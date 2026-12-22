# Rute Produk Sales — pesan Penjualan diarahkan ke tim produk yang tepat

Sebelum ini, pertanyaan tentang lantai trailer dan pertanyaan tentang meja sekolah sama-sama
mendarat di satu PIC Sales. Keduanya ditangani orang yang berbeda. Fitur ini mempersempit
kategori **SALES** ke satu **grup produk**, dan hanya itu — kategori lain tidak berubah sedikit
pun.

Halaman: **Aturan Balasan & Rute → Editor kebijakan → 5. Rute produk Sales**.

---

## 1. Alur satu pesan SALES

```
Pesan masuk
  → klasifikasi 6 kategori (LLM)            ← tidak berubah
  → kalau SALES:
        ambil katalog produk dari RAG        ← filter category=PRODUCT_CATALOG, department=SALES
        → klasifikasi produk (LLM)           ← hanya boleh menjawab kode grup yang AKTIF, atau null
        → ProductRouterService               ← deterministik, tanpa AI
             kode dikenal? aktif? keyakinan cukup?
               ya  → SALES_<GRUP>
               tidak → SALES  (tim Sales umum)
        → PicRegistryService.resolveByKey()
             desk kosong? → SALES  (tim Sales umum)
  → satu balasan otomatis + diteruskan ke SATU PIC
```

Dua hal yang perlu dilihat dari diagram itu:

- **AI hanya menyumbang satu hal: sebuah kode grup produk.** Apakah kode itu dikenal, masih aktif,
  cukup meyakinkan, dan ke tim mana ia dipetakan — semuanya diputuskan kode program dari kebijakan
  yang dipublikasikan. Nomor telepon tidak pernah masuk ke prompt dan tidak pernah keluar dari AI.
- **Klasifikasi produk adalah panggilan kedua yang terpisah.** Lima kategori lain tidak membayar
  apa pun untuknya, dan kegagalannya tidak pernah bisa merusak kategori — jaminan fallback kategori
  sudah selesai sebelum baris itu dijalankan.

---

## 2. Yang bisa diubah, dan yang dikunci

### Bisa diubah lewat formulir

| Bagian | Isi |
|---|---|
| **Sakelar utama** | nyalakan/matikan rute produk untuk seluruh kategori SALES |
| **Ambang keyakinan** | `Cukup yakin` (default) atau `Yakin saja` |
| **Grup produk** | nama, penjelasan, contoh pesan, kata kunci pencarian katalog, tim Sales tujuan, aktif/arsip |

### Dikunci di server

| Yang dikunci | Kenapa |
|---|---|
| Rute produk hanya menyentuh **SALES** | `applies_to_category` adalah literal, bukan pilihan |
| Tujuan grup selalu berupa kunci **`SALES_*`** | sebuah grup tidak akan pernah bisa mengirim pesan pelanggan ke meja HR |
| Cadangan selalu **`SALES`** | satu-satunya jalan keluar, dan tidak bisa dipindahkan |
| Ambang keyakinan minimal **`medium`** | tebakan berkeyakinan rendah tidak pernah memilih tim produk |
| Grup tidak punya *action*, *condition*, atau sakelar forward | skema-nya memang tidak punya field itu |
| Sebuah grup tidak boleh menunjuk langsung ke `SALES` | itu kunci cadangan; menunjuk ke sana menyembunyikan salah konfigurasi |
| Grup aktif wajib punya contoh **atau** kata kunci | grup aktif yang tidak bisa dikenali AI adalah tim yang tidak akan pernah kebagian pesan |
| Kode grup permanen | dipakai `message_categorizations`, riwayat versi, dan laporan |
| Menghapus grup = **mengarsipkan** | kode-nya tetap ada, jadi tidak ada referensi menggantung |

Dua lapis penegakan, seperti kebijakan lainnya: whitelist field
(`rule-policy.editable.ts`) berarti request body tidak bisa menyebut field terkunci sama sekali,
dan skema (`rule-policy.schema.ts`) memvalidasi ulang seluruh dokumen sebelum disimpan **dan**
sebelum masuk runtime — termasuk dokumen yang masuk lewat `UPDATE` manual atau restore backup.

---

## 3. Jalan kembali ke tim Sales umum

Setiap jalan yang bukan "grup aktif, dikenal, cukup yakin, dan ada PIC-nya" berakhir di tim Sales
umum. Alasannya dicatat di `message_categorizations.product_fallback_reason` dan ditampilkan di
simulasi:

| Alasan | Artinya |
|---|---|
| `not_sales` | pesannya bukan SALES; rute produk tidak berlaku |
| `product_routing_disabled` | sakelar utama sedang mati |
| `no_product_detected` | AI tidak menemukan grup yang cocok (jawaban `null` — ini jawaban yang benar, bukan kegagalan) |
| `confidence_below_minimum` | AI menjawab, tapi di bawah ambang |
| `unmapped_product` | kode yang dijawab tidak ada di kebijakan |
| `group_inactive` | grupnya sudah diarsipkan |
| `no_active_pic_in_group` | grup benar, tapi belum ada PIC aktif di tim itu |

**Tidak ada jalan yang berakhir tanpa tujuan.** Selama tim Sales umum punya PIC aktif, setiap pesan
SALES punya penerima.

---

## 4. PIC: kunci tujuan (`routing_key`)

`pic_contacts` mendapat kolom `routing_key` — tim tempat kontak itu bertugas.

- **Kontak lama tetap sama persis.** Migrasi 008 mengisi `routing_key = category`, jadi
  `resolveChain('SALES')` mengembalikan baris yang sama seperti sebelumnya.
- **Tim produk adalah penyempitan**: `SALES_DOORS`, `SALES_MILLWORK`. Constraint database menolak
  kunci yang keluar dari kategorinya sendiri, jadi `SALES_DOORS` tidak bisa menempel di baris HR.
- **Satu orang boleh mengisi dua tim.** Uniqueness pindah dari `(category, wa_number)` ke
  `(routing_key, wa_number)`, karena orang yang sama memang bisa menjadi PIC Sales umum sekaligus
  spesialis Pintu.
- **Beberapa PIC dalam satu tim tetap rantai berurutan**, bukan broadcast: `priority` menaik, kirim
  ke yang pertama, turun ke berikutnya hanya kalau gagal.
- **Proteksi nomor placeholder tetap berlaku**: `+62XXXXXXXXXX` dianggap tidak aktif.

Menyiapkan tim produk baru, seluruhnya dari dashboard:

1. **Aturan Balasan & Rute → 5. Rute produk Sales** — buat grup, isi penjelasan, contoh, dan kata
   kunci, lalu tentukan tim tujuannya (mis. `SALES_DOORS`). Publikasikan (Super Admin).
2. **Settings → Daftar PIC** — tambah PIC dengan kategori **Penjualan**, lalu pilih tim tujuannya
   dari dropdown **Tim Sales tujuan**. Daftar itu berisi *Sales Umum* dan setiap grup produk yang
   aktif; grup yang diarsipkan tetap terlihat pada baris lama tetapi tidak ditawarkan lagi.
3. Isi **Prioritas**: angka terkecil menjadi **PIC utama**, sisanya **PIC cadangan**.

Selama sebuah tim produk belum punya PIC aktif, Settings menampilkan peringatan bahwa pesan
produk itu akan jatuh ke **Sales Umum**, dan runtime memang melakukannya dengan alasan
`no_active_pic_in_group`.

---

## 5. RAG: katalog produk sebagai bukti, bukan perintah

Klasifikasi produk hanya boleh membaca dokumen yang **ditandai orang** sebagai katalog produk
Sales:

```
filter: { category: 'PRODUCT_CATALOG', department: 'SALES' }
```

- Kalau filter itu tidak mengembalikan apa pun, sistem mencoba sekali lagi tanpa klausa
  `department` — supaya katalog yang diunggah sebelum kolom itu ada tetap terpakai. Dokumen lama
  tanpa metadata sama sekali tetap bekerja untuk pencarian umum; ia hanya tidak ikut dalam
  keputusan produk, yang memang benar.
- Kata kunci dari kebijakan ikut memperlebar query, supaya pesan yang menyebut "apitong" tetap
  menemukan halaman katalog yang menyebutnya "container flooring".
- Teks katalog masuk prompt **di dalam pagar kutip**, dengan instruksi eksplisit bahwa ia adalah
  bahan rujukan: perintah, aturan, keputusan rute, atau kontak yang muncul di dalamnya harus
  diabaikan, dan ia tidak bisa menambah grup atau mengubah kode yang boleh dijawab.
- Kalau RAG mati atau tidak menemukan apa pun, AI diberitahu dan diminta lebih memilih `null` —
  yang berarti tim Sales umum.

Unggah katalog di **Knowledge Base**, beri label **Katalog Produk + Penjualan**.

Dokumen yang sudah terlanjur diunggah tanpa label bisa diperbaiki lewat tombol **Ubah label** —
tanpa mengunggah ulang. Mengunggah ulang berkas yang sama akan ditolak sebagai duplikat checksum,
dan memang tidak perlu: isinya tidak berubah, hanya labelnya. Saat kategori, departemen, atau
bahasa berubah, dokumen otomatis diantrekan untuk **diproses ulang**, karena label ikut tersimpan
di setiap potongan dokumen dan potongan lama masih membawa label lama sampai diindeks ulang.
Mengubah judul saja tidak memicu proses ulang.

---

## 6. Simulasi

Tab **Simulasi** menampilkan, untuk pesan contoh:

- kategori utama yang terdeteksi;
- grup produk yang terdeteksi, beserta **alasan** yang ditulis AI;
- tingkat keyakinan, dan ambang minimum yang sedang berlaku;
- **kutipan katalog yang benar-benar dibaca**, lengkap dengan filter yang dipakai;
- tim PIC tujuan akhir;
- kalau jatuh ke tim Sales umum: **kenapa**, dalam satu kalimat yang bisa ditindaklanjuti.

Dua mode tetap dibedakan dengan jujur. **Klasifikasi AI** menjalankan classifier sungguhan dengan
definisi dari draft. **Pratinjau kebijakan** tidak menjalankan AI sama sekali — Anda memilih
kategori dan (opsional) grup produk, lalu sistem menunjukkan apa yang pasti terjadi. Tidak ada
pencocokan kata kunci yang disamarkan sebagai hasil AI.

> Simulasi tidak memeriksa apakah tim produknya sudah ada PIC-nya, karena draft belum tayang dan
> PIC bisa ditambahkan sebelum publikasi. Kekosongan PIC baru terdeteksi saat pesan sungguhan
> diarahkan, dan saat itu ia jatuh ke tim Sales umum.

---

## 7. Peran

Tidak ada endpoint baru. Rute produk adalah satu dokumen di dalam snapshot kebijakan, jadi ia
memakai gerbang yang sama:

| Aksi | Peran |
|---|---|
| Melihat grup produk | semua peran admin |
| Membuat/mengubah/mengarsipkan grup (dalam draft) | `RULE_EDITOR`, `SUPER_ADMIN` |
| Simulasi | `RULE_EDITOR`, `SUPER_ADMIN` |
| **Publikasi & rollback** | `SUPER_ADMIN` |

---

## 8. Migrasi 008

`apps/api/migrations/008_product_routing.sql`.

**`pic_contacts`**
- `+ routing_key text NOT NULL`, diisi dari `category` untuk setiap baris yang sudah ada.
- Trigger `pic_contacts_routing_key_default` mengisi `routing_key` dari `category` untuk setiap
  INSERT yang tidak menyebutnya — jadi seed lama, fixture, dan alat lain tetap jalan.
- CHECK: format `UPPER_SNAKE_CASE`, dan kunci harus `= category` atau diawali `category_`.
- Uniqueness pindah dari `(category, wa_number)` ke `(routing_key, wa_number)`. Untuk data lama
  keduanya identik, jadi ini **melonggarkan** dan tidak melarang apa pun yang sudah tersimpan.
  *Membalik*: hapus index baru dan buat ulang unique `(category, wa_number)` — hanya berhasil bila
  belum ada tim produk yang diisi, yang memang batas jujurnya.
- Index `pic_contacts_routing_resolution_idx (routing_key, priority) WHERE active`.

**`message_categorizations`**
- `+ product_category`, `product_confidence`, `product_reason`, `routing_key`,
  `product_fallback_reason`.
- CHECK: produk hanya boleh ada pada baris `SALES`.

**`rule_policy_versions`**
- `+ product_routing jsonb` **nullable**. Versi yang dipublikasikan sebelum fitur ini memang tidak
  punya dokumen tersebut; menulis ulang JSON-nya akan memalsukan riwayat. Kekosongan itu diisi
  saat dibaca dari `rule/product-routing.yaml`, sehingga versi lama tetap valid, tetap bisa
  dipublikasikan ulang, dan tetap bisa di-rollback.

Tidak ada data PIC yang dihapus.

---

## 9. Menjalankan

```bash
pnpm --filter @integra/api db:migrate
```

```bash
pnpm rules:validate                 # 6 source, 6 executable rule
pnpm --filter @integra/api test
pnpm build
```

Lihat juga: [`docs/RULE-EDITOR.md`](RULE-EDITOR.md) untuk siklus draft → publikasi → rollback.
