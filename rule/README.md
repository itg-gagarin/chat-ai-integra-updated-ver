# Integra rule source — v2.1

Semua berkas `*.yaml` di direktori ini adalah **sumber default (bootstrap)**. Aplikasi memindai
direktori secara rekursif, memvalidasi struktur aktual, menghitung SHA-256, lalu
mengompilasinya ke model runtime **tanpa mengubah berkas sumber**. Tidak ada endpoint HTTP yang
menulis ke berkas di sini.

> **Sejak Rule Editor (migration 007) dan rute produk (migration 008):** lima dari enam berkas — `categories.yaml`,
> `routing.yaml`, `response-policy.yaml`, `fallback.yaml`, `product-routing.yaml` — bisa **ditimpa saat runtime** oleh
> kebijakan yang dipublikasikan dari dashboard (`rule_policy_versions`, status `PUBLISHED`).
> Keenam YAML tetap dimuat lebih dulu pada setiap reload; bila tidak ada baris `PUBLISHED`,
> YAML-lah yang jalan. `pic.yaml` tidak pernah ditimpa. Detail lengkap: [`docs/RULE-EDITOR.md`](../docs/RULE-EDITOR.md).

Rule source v2 melayani satu produk: **klasifikasi 1 pesan → 1 balasan otomatis → forward ke
PIC**. Mesin percakapan multi-turn v1 (`global.yaml`, `router.yaml`, `handoff.yaml`,
`prompt-policy.yaml`, `retrieval-policy.yaml`) sudah dihapus.

> **Sejak migration 029:** daftar kategori adalah bagian dari kebijakan (`categories.output.category`), jadi
> kategori baru ditambah dari dashboard, bukan di kode. Enam kategori di berkas ini adalah bawaannya.
> Aturan "selalu dibalas" kini hanya berlaku untuk `SALES`, dan "selalu diteruskan" untuk `SALES`, `HR`, `OTHERS`.

## Tujuh berkas

| Berkas | Root key | Kind | Isi |
|---|---|---|---|
| `categories.yaml` | `categories` | `CATEGORY_POLICY` | definisi 6 kategori + contoh diskriminatif |
| `routing.yaml` | `routing` | `EXECUTABLE` | kategori → aksi (6 executable rule) |
| `pic.yaml` | `pic` | `PIC_REGISTRY` | daftar PIC per kategori + urutan priority |
| `response-policy.yaml` | `response_policy` | `RESPONSE_POLICY` | gaya balasan per kategori × bahasa |
| `fallback.yaml` | `fallback` | `FALLBACK_POLICY` | low-confidence, provider down, `others_auto_ack` |
| `product-routing.yaml` | `product_routing` | `PRODUCT_ROUTING` | grup produk Sales → tim PIC produk |
| `sales-intake.yaml` | `sales_intake` | `SALES_INTAKE` | checklist yang dikumpulkan sebelum lead SALES diserahkan ke PIC |

Hanya `routing.yaml` yang menghasilkan executable rule. Lima berkas lain adalah policy
document yang dibaca runtime lewat `RuleRegistryService.getPolicy(kind)`.

> Enam dari tujuh berkas bisa **ditimpa saat runtime** oleh kebijakan yang dipublikasikan dari
> dashboard; sejak 2026-09-26 `sales-intake.yaml` termasuk di dalamnya. Hanya `pic.yaml` yang tidak
> pernah ditimpa. Versi yang diterbitkan sebelum sebuah dokumen ada akan memakai berkas YAML-nya,
> sehingga rollback ke versi lama tetap berjalan.

## Kategori

`SALES`, `HR`, `SUPPLIER`, `JOB`, `EXIM`, `OTHERS` — datar, tanpa intent/topic/message_type.

Empat aturan pemisah yang paling sering salah dan sudah dikodekan di `categories.yaml`:

- **SALES vs SUPPLIER ditentukan oleh arah, bukan barangnya.** Customer meminta Integra
  menyediakan kayu/material/furniture → `SALES`. Vendor menawarkan barang/jasa ke Integra →
  `SUPPLIER`. Pesan bisa menyebut barang yang sama persis; yang membedakan hanya arah.
  (Aturan ini dipindahkan dari `router.yaml` v1 `material_request_policy`.)
- **Komplain pelanggan adalah `SALES`, bukan `HR`.** Barang rusak, salah kirim, sengketa
  invoice/harga → `SALES`. `HR` khusus urusan karyawan dan ketenagakerjaan. Komplain layanan
  tanpa tuduhan pelanggaran (sopir kasar saat bongkar muat) tetap `SALES`.
- **Laporan pelanggaran oleh karyawan selalu `HR`, siapa pun pelapornya.** Sales minta DP ke
  rekening pribadi, purchasing minta fee, pencurian, pelecehan, intimidasi → `HR` dengan label
  `misconduct_report`, bukan departemen orang yang dilaporkan (lihat label peringatan di bawah).
- **Vendor yang menjual sesuatu untuk karyawan adalah `HR`, bukan `SUPPLIER`.** Asuransi
  karyawan, benefit, payroll, training, agensi rekrutmen. Yang menentukan adalah untuk siapa
  barang/jasa itu dibeli: pabrik (`SUPPLIER`) atau orangnya (`HR`).
- **Furnitur yang belum punya grup produk tetap `SALES`.** Lemari pakaian, rak, dipan → tim Sales
  umum. Barang yang menempel pada furnitur tetapi bukan furnitur atau produk kayu — kasur, spring
  bed, busa, lemari plastik — adalah `OTHERS` dengan alasan `out_of_scope`.

`OTHERS` juga menampung setiap pesan yang tidak bisa ditempatkan dengan confidence memadai.

### Alasan `OTHERS` dan label peringatan (2026-09-24)

Setiap pesan `OTHERS` wajib membawa satu alasan, dan alasan itulah yang menentukan apakah
pengirim mendengar apa pun. Semuanya tetap diteruskan ke PIC.

| Alasan | Dibalas? | Isi balasan |
|---|---|---|
| `out_of_scope` | ya, **hanya saat keyakinan tinggi** | penolakan yang menyebut lini produk Integra |
| `media_no_caption` | ya | minta pengirim menjelaskan kebutuhannya secara singkat |
| `unclear` | ya, bila `others_replies.unclear` menyala | pertanyaan klarifikasi (ditulis model, cadangan `others_messages.unclear`), paling banyak `unclear_follow_up.max_asks` kali (bawaan 2); giliran berikutnya dibalas `others_messages.unclear_handover` dan diteruskan ke General PIC (`unclear_escalated`) |
| `spam`, `greeting`, `admin` | tidak | — |

Tiga alasan terakhir dikunci di schema, bukan sekadar disetel `false`: membalas spam menandakan
nomor ini aktif. Sapaan polos tetap dibalas lewat `salutation_reply`.

`unclear` (2026-10-30): hitungannya per percakapan yang masih dipegang AI. Sapaan/terima kasih/stiker
tidak dihitung dan tidak mereset; giliran berkategori bisnis mereset. Tidak ada dua balasan bot yang
sama dalam satu percakapan: `others_messages.unclear` dan `unclear_handover` berisi daftar variasi
per bahasa (string tunggal lama tetap diterima sebagai satu variasi).

Enam label peringatan — `legal_threat_or_abuse`, `repeated_chasing`, `money_dispute`,
`human_requested`, `employee_inquiry`, `misconduct_report`. Empat yang pertama tidak pernah mengubah
tujuan maupun balasan. Dua sisanya mengubah balasan, dan aturannya ada di kode, bukan di YAML, jadi
tidak bisa dimatikan dari dashboard:

- `employee_inquiry`: pihak luar yang menanyakan atau memverifikasi karyawan tertentu dibalas dengan
  teks baku kategori (`response-policy.yaml` → `categories.HR.messages`) apa adanya, bukan tulisan
  AI, dan tanpa nomor PIC, sementara HR tetap menerima pesannya. Sampai 2026-12-11 pesan ini tidak
  dibalas sama sekali (`PRIVACY_FLAG`).
- Laporan tentang staf HR selalu masuk `INTERNAL_AUDIT`, apa pun jenisnya (2026-12-23).
- Pengecualian `INTERNAL_AUDIT` (2026-12-23): laporan lewat WhatsApp ditanyai dulu checklist-nya (siapa, departemen,
  lokasi) sebelum diteruskan, paling lama 1 jam. Lihat `docs/MISCONDUCT-REPORT-PLAN.md` §5c.
- `misconduct_report` (2026-12-11): seseorang, karyawan atau pihak luar, melaporkan pelanggaran
  atau perbuatan tidak menyenangkan oleh karyawan. Satu-satunya label yang juga mengubah tujuan
  (tabel user 2026-12-23), menurut jenis laporan (`report_type`), apa pun kategori dari AI:
  ketenagakerjaan, K3, serta etika dan perilaku masuk **HR** (`HR_MISCONDUCT`, lalu PIC HR, lalu
  rantai fallback biasa); fraud/korupsi/kickback, kerahasiaan data, dan laporan yang jenisnya belum
  jelas masuk **Internal Audit** (`INTERNAL_AUDIT`) dan hanya diteruskan ke PIC-nya. Tanpa PIC aktif
  di Internal Audit, laporan tidak dialihkan ke HR atau PIC umum; yang muncul adalah peringatan. Selama kategori `INTERNAL_AUDIT` belum dibuat dan
  dipublikasikan dari dashboard (atau diarsipkan), semua laporan masuk HR. Berkas `categories.yaml` masih menulis
  "HR" untuk laporan; kode yang memindahkannya (`REPORT_TYPE` di `misconduct-report.ts`). Matter percakapan menyimpan
  `INTERNAL_AUDIT_MISCONDUCT` (atau `HR_MISCONDUCT`), jadi pesan susulan di-relay ke PIC
  yang sama, dan percakapan itu tidak dipecah menjadi matter baru, kecuali laporan fraud atau
  kebocoran data di percakapan yang dipegang HR: itu menjadi matter baru untuk Internal Audit. Subjek email forward
  diawali `[Laporan pelanggaran – rahasia]`, dan email itu tidak membawa CC/BCC global dari
  Settings (termasuk pesan susulan, kirim ulang, sweeper, dan fallback ke PIC HR). Balasan ditulis AI dan
  mengikuti kata-kata user (teks baku `misconduct_report`): terima kasih sudah mempercayakan
  laporan, laporan sudah diterima dan akan ditangani, dan tim terkait akan menghubungi pelapor untuk
  informasi lebih lanjut. AI boleh menambah satu kalimat singkat kepedulian yang wajar, tanpa
  empati berlebihan (tanpa "sangat menyesal", pujian "sudah berani", tanda seru, atau tumpukan
  kalimat), 2–3 kalimat. Kata "rahasia" boleh tetapi tidak wajib. Balasan tidak meminta atau
  menawarkan tambahan data (detail, bukti, waktu, tempat, identitas) dan tidak bertanya; tim yang
  menghubungi pelapor, bukan sebaliknya. Tanpa kontak PIC, tanpa nama orang yang dilaporkan, tanpa
  penilaian, janji sanksi, atau waktu; bila gagal pemeriksaan di kode, `response-policy.yaml` → `misconduct_report` dikirim apa adanya.
  Bila pesan membawa kedua label, `misconduct_report` yang berlaku. Kode: `misconduct-report.ts`.

## Action matrix (`routing.yaml`)

| Kategori | Auto-reply | Kontak PIC di balasan | Forward |
|---|---|---|---|
| `SALES` | ya | ya | Sales PIC |
| `HR` | ya | ya | HR PIC |
| `SUPPLIER` | ya | ya | Purchasing |
| `JOB` | ya | ya | Recruitment — **selalu**, tanpa syarat CV |
| `EXIM` | ya | ya | Exim |
| `OTHERS` | **tidak** | — | General PIC, tanpa balasan |

**Penyimpangan dari PRD yang disengaja (2026-09-02, disetujui):** FR-05 dicabut — JOB selalu
diteruskan, dengan atau tanpa CV. FR-06 diubah bentuknya — kontak PIC ada **di dalam teks
auto-reply** kelima kategori, bukan pesan terpisah untuk Exim saja. Pengirim menerima satu pesan.

Adapter menerjemahkan tiap entri menjadi satu rule: `SEND_AUTO_REPLY`/`NO_AUTO_REPLY` → `SET_PIC`.

Action set: `SET_PIC`, `SEND_AUTO_REPLY`, `NO_AUTO_REPLY`, `MANUAL_REVIEW`.

`resolvable: true` menyalakan tombol Selesai (Resolved): PIC menandai percakapan selesai dan diingatkan lewat
email bila belum. Hanya di kategori itu balasan boleh menyebut tim akan menghubungi pelanggan.
`response_policy.categories.*.facts` (opsional, maksimal 30) berisi fakta yang disetujui departemen dan boleh
disampaikan AI; isinya diatur di dashboard, tab Balasan.

### Yang tidak bisa dilonggarkan — lewat YAML maupun lewat dashboard

Schema adapter menolak, bukan sekadar memperingatkan, bila sebuah dokumen mencoba:

- memberi `OTHERS` auto-reply (FR-07),
- mematikan `forward` di kategori mana pun — pesan tidak boleh hilang,
- menghilangkan `include_pic_contact` dari kategori non-OTHERS,
- memberi `OTHERS` kontak PIC yang tidak akan pernah terkirim,
- menghapus tautan karier dari balasan `JOB` di salah satu bahasa,
- menghapus `{name}` atau `{number}` dari `pic_contact_line`,
- menghapus `price`/`stock_availability`/`delivery_schedule`/`order_confirmation` dari
  `must_not_promise`,
- membuat cabang `fallback` berhenti mem-forward,
- mengarahkan grup produk ke tim di luar Sales, atau menurunkan ambang keyakinan produk ke `low`,
- menyalakan balasan untuk `OTHERS` beralasan `spam`, `greeting`, atau `admin`,
- menetapkan `unclear_follow_up.max_asks` di luar 1–5.

Jadi matriks §2.3 tidak bisa dilanggar dengan mengedit YAML saja. Schema yang sama
(`apps/api/src/rules/rule-policy.schema.ts`) juga memvalidasi kebijakan yang dipublikasikan dari
dashboard — bukan salinannya, melainkan objek yang sama — jadi tidak ada jalur masuk yang
standarnya lebih longgar.

## PIC (`pic.yaml`)

Satu kategori boleh punya **beberapa** nomor. Pengiriman tetap ke **satu** tujuan: runtime
menelusuri entri aktif kategori tersebut menurut `priority` menaik dan mengirim ke yang
pertama berhasil (`strategy: sequential_by_priority`, `broadcast: false`). Cadangan adalah
baris lain dengan priority lebih besar — tidak ada kolom `backup_wa_number`.

Bentuknya sama dengan tabel `pic_contacts`; schema juga menolak nomor kembar dalam satu
kategori, mencerminkan `UNIQUE (category, wa_number)` di database.

> **Nomor di berkas ini adalah placeholder** (`+62XXXXXXXXXX`, `+62YYYYYYYYYY`) dan `name`
> adalah label peran. Nomor dan nama asli masuk lewat seed/env pada Stage 5, tidak pernah
> di-commit.

## Fallback (`fallback.yaml`)

`confidence = low`, provider gagal, atau output tidak lolos schema → `category = OTHERS`,
`needs_manual_review = true`, tanpa auto-reply, **tetap di-forward**. Tidak ada jalur yang
membuang pesan.

`others_auto_ack` default `false` sesuai FR-07. Nyalakan flag ini bila pilot menunjukkan
masalah UX — teks balasannya sudah tersedia di `response-policy.yaml` bagian `OTHERS`.

## Rute produk (`product-routing.yaml`)

Kategori `SALES` — dan hanya `SALES` — bisa dipersempit ke satu **grup produk**, lalu diteruskan
ke tim Sales yang menanganinya (`SALES_DOORS`, `SALES_MILLWORK`, …). Produk yang tidak dikenali,
ragu-ragu, diarsipkan, atau belum punya PIC otomatis kembali ke tim Sales umum (`SALES`).

Grup produk tidak punya *action*: satu-satunya hal yang bisa dinyatakan adalah tim tujuan. Detail
lengkap: [`docs/PRODUCT-ROUTING.md`](../docs/PRODUCT-ROUTING.md).

Lima kata kunci yang dulu dipakai dua meja sekaligus sudah diperbaiki (2026-09-24): `container`
dan `kontainer` dicabut dari lantai truk karena "2 x 40HC" menyatakan volume pesanan, bukan lantai
kendaraan; `lantai`, `panel`, `custom`, dan `pengadaan` diganti bentuk majemuknya. Sebuah test
menjaga agar tidak ada kata kunci yang dimiliki dua grup aktif sekaligus.

## Intake SALES (`sales-intake.yaml`)

Sejak 2026-09-25, pesan `SALES` tidak langsung diteruskan. Bot menanyakan checklist lebih dulu,
lalu menyerahkan lead itu ke PIC beserta jawabannya.

| | Isi |
|---|---|
| Checklist pendek | produk, material, jumlah, target waktu, sertifikasi — untuk pesanan lokal biasa |
| Checklist penuh | produk, material, volume kontainer, negara tujuan, target waktu, sertifikasi — untuk indikasi ekspor atau borongan |
| Batas bertanya | maksimal 6 giliran, satu pertanyaan per balasan (berhenti lebih awal begitu checklist lengkap) |
| Batas waktu | handover otomatis setelah pembeli diam 6 jam, atau intake berumur 24 jam |

Yang menghentikan intake lebih awal: checklist lengkap, pembeli bilang belum bisa menjawab,
pembeli minta bicara dengan staf, muncul label peringatan, atau pesannya berupa komplain. Dua yang
terakhir tidak pernah ditanyai sama sekali — pesannya dibalas lewat jalur biasa yang membawa nada
empati, lalu langsung diteruskan dengan jawaban yang sudah sempat terkumpul.

Tiga hal yang dikunci schema, bukan sekadar disetel di berkas:

- **Pertanyaan ditulis di berkas ini, bukan dikarang model.** Model hanya membaca jawaban dan
  mengisi kunci yang sudah ditentukan. Bot yang mengarang pertanyaannya sendiri adalah bot yang
  bisa mengarang harga.
- **`max_ask_turns` tidak bisa lebih dari 6** (dinaikkan dari 4 pada 2026-10-16, ketika checklist
  ekspor menjadi 6 pertanyaan dan lokal 5; MOQ dihapus). Ini batas atas, bukan jumlah: intake
  berhenti begitu checklist lengkap atau pembeli tidak mau menjawab lagi.
- **Field `items` dan `lead_time` tidak bisa dihapus**, dan checklist pendek tidak boleh kosong.

Sejak 2026-09-26 berkas ini ikut dalam kebijakan yang diterbitkan: kalimat pertanyaan, batas
giliran, dan batas waktunya bisa diubah, disimulasikan, dan di-rollback dari dashboard. Yang tetap
di repositori hanyalah **daftar field**-nya, karena setiap field harus dikenali prompt ekstraksi.

Keluar dari intake **selalu** menghasilkan forward. Karena forward-nya ditunda, penyapu di worker
(`maintenance`, default tiap 5 menit) adalah satu-satunya yang menjamin lead tetap sampai meski
pembeli berhenti membalas. Matikan intake lewat `enabled: false` bila perlu kembali ke perilaku
lama: satu balasan, langsung diteruskan.

## Menjalankan

```bash
pnpm rules:validate
```

Keluaran yang diharapkan: `Validated 7 YAML sources and 6 executable rules`.

```bash
pnpm --filter @integra/api test
pnpm build
```

Reload di production tetap eksplisit lewat `POST /api/v1/rules/reload` — sekarang **`SUPER_ADMIN`
saja**, bukan service token. Rollback berkas YAML tetap `git revert` lalu reload; rollback
kebijakan yang dipublikasikan dari dashboard dilakukan lewat halaman Aturan Balasan & Rute
(lihat [`docs/RULE-EDITOR.md`](../docs/RULE-EDITOR.md) §4).
