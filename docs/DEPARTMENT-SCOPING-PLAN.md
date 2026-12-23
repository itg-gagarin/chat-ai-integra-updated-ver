# User per department dan penutupan celah otorisasi (rencana kerja)

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: agent. Dibuat: 2026-11-19.
**Status: disetujui user (2026-11-19). Tahap 0 (`ef6114b`), Tahap 1 (`2771bbc`), Tahap 2 (`da2ec97`), Tahap 3
(`ece7667`), Tahap 4 (`bf693a1`), Tahap 5 (`19b73e2`) dan Tahap 6
selesai.**

## 1. Latar belakang

User ingin membuat akun per department, dan tiap akun hanya melihat dan menangani data department-nya.

Kondisi sekarang (audit 2026-11-19):

- Ada lima role (`SUPER_ADMIN`, `RULE_EDITOR`, `KNOWLEDGE_EDITOR`, `ANALYST`, `VIEWER`) di `admin_users.role`
  (migrasi 002). Akun **tidak** punya department, jadi setiap akun melihat semua data.
- Belum ada endpoint atau halaman untuk membuat user atau mengganti role. Itu hanya bisa lewat SQL.
- Token JWT stateless (8 jam). `AdminGuard` (`apps/api/src/rules/admin.guard.ts`) tidak membaca database, jadi
  user yang di-DISABLE atau diturunkan role-nya tetap punya akses lama sampai token kedaluwarsa.
- Celah yang membuat pembatasan department percuma kalau tidak ditutup dulu:
  - Endpoint internal worker (`channels/internal/claim|complete|intake/sweep`, `playground/internal/process`) dan
    `POST channels/messages` bisa dipanggil role apa pun dengan bearer token. `internal/complete` menerima rencana
    balasan dari pemanggil, jadi VIEWER bisa mengirim WhatsApp ke nomor mana pun dari nomor bisnis.
  - CRUD PIC (`apps/api/src/pic/pic.controller.ts`) tanpa `@Roles`: lead bisa dialihkan ke alamat lain.
  - Upload, proses, relabel, dan reindex knowledge tanpa `@Roles`. Role `KNOWLEDGE_EDITOR` tidak dipakai di API.
  - `resend-forward` tanpa `@Roles`.

Department yang dipakai: kategori pesan di `packages/shared/src/constants.ts:63`
(`SALES`, `HR`, `SUPPLIER`, `JOB`, `EXIM`, `OTHERS`) dan department knowledge di baris 202 (`GENERAL` menggantikan
`OTHERS`).

## 2. Keputusan

### Dari user (2026-11-19)

| Topik | Keputusan |
|---|---|
| Jumlah department per user | **Beberapa.** Tiap user punya daftar department; daftar kosong berarti semua department. |
| OTHERS dan belum terklasifikasi | **Hanya user tanpa batas** (SUPER_ADMIN dan user dengan daftar kosong). `OTHERS` tidak bisa di-assign. |
| Kategori percakapan berubah | **Ikut kategori terkini.** Percakapan pindah ke department baru dan hilang dari department lama. Aturan kategorinya `conversationCategoryJoins`, yang sama dengan list dan laporan. |
| `channels.controller.ts` | **Boleh diubah, kecuali handler `webhook` dan log-nya**, yang tidak boleh disentuh. |

### Default PM (bisa diubah user sebelum mulai)

| Topik | Default | Alasan |
|---|---|---|
| Role vs department | Role tetap menentukan *aksi*; department menentukan *data*. Keduanya independen. | Tidak perlu role baru per department. |
| SUPER_ADMIN | Selalu tanpa batas (CHECK di database). | Super admin mengelola user dan settings global. |
| Rule policy | Membuat draft hanya untuk RULE_EDITOR **tanpa** department. Membaca tetap untuk semua. | Policy berlaku untuk semua kategori sekaligus, jadi tidak bisa dibatasi per department. |
| Menulis PIC | SUPER_ADMIN saja. User department hanya melihat PIC di kategorinya. | Mengubah PIC sama dengan mengalihkan lead; risikonya tinggi. |
| Menulis knowledge | SUPER_ADMIN dan KNOWLEDGE_EDITOR. KNOWLEDGE_EDITOR ber-department hanya bisa menulis dokumen di department-nya; `GENERAL` hanya untuk user tanpa batas. | Memberi arti nyata pada role KNOWLEDGE_EDITOR. |
| Membaca knowledge | Department sendiri ditambah `GENERAL`. | Dokumen umum dibutuhkan semua department. |
| Export Excel | Tetap untuk semua role seperti sekarang, tapi dibatasi department. | Tidak mengubah keputusan export yang sudah ada. |
| Model usage (biaya LLM) | Hanya user tanpa batas. | Biaya tidak terbagi per department. |
| Akses di luar scope lewat id | Menjawab **404**, bukan 403. | Supaya keberadaan percakapan department lain tidak bocor. |

### Dari user (2026-12-23): admin department

- Role baru `DEPARTMENT_ADMIN` (migration 035), wajib punya minimal satu department. Ia mengubah setting
  department-nya sendiri dan tidak melihat setting department lain.
- Boleh: deskripsi dan contoh kategori, auto-reply, pertanyaan, tombol Resolved, PIC, email (pertanyaan,
  tanda tangan, CC, panduan), dan knowledge department-nya. Balasan laporan pelanggaran: HR, atau
  INTERNAL_AUDIT bila kategori itu aktif.
- Tetap `SUPER_ADMIN`: nama, arsip dan kerahasiaan kategori, tujuan forward, panduan bersama, batas intake,
  product routing, mode email, akun, dan hapus permanen knowledge.
- Simpan = langsung berlaku sebagai versi policy baru (bisa di-rollback). Tidak ada langkah persetujuan.
- Endpoint: `GET/POST /department-settings/:code`, `GET/POST /settings/email-channel/departments/:code`.
  Akun yang dibatasi department mendapat 403 di `/rules*` dan `/settings/email-channel`.
- `ANALYST` tampil sebagai "Staff": menjawab customer, tidak mengubah setting. `RULE_EDITOR` dan
  `KNOWLEDGE_EDITOR` tidak lagi ditawarkan untuk akun baru.

## 3. Spesifikasi

Dikerjakan bertahap; PM meninjau tiap tahap sebelum tahap berikutnya. Tahap 0 bisa dirilis sendiri.

### Tahap 0 — Tutup celah otorisasi

- **Endpoint khusus worker.** Pindahkan `serviceTokenOnly` dari `observability.controller.ts` ke
  `apps/api/src/auth/` sebagai guard `ServiceTokenOnlyGuard`. Pasang di `channels/internal/*`,
  `playground/internal/process`, dan `POST channels/messages`.
  - README baris 185 menulis `channels/messages` sebagai "admin / service token". **Konfirmasi dulu ke user** bahwa
    tidak ada yang masih memanggilnya dengan token admin; uji manual cukup lewat Playground.
- **PIC:** `@Roles('SUPER_ADMIN')` di `create`, `update`, dan `delete`. `GET` tetap untuk semua role. Web: tombol
  tambah, edit, dan hapus di `pic-directory.tsx` hanya untuk SUPER_ADMIN.
- **Knowledge:** `@Roles('SUPER_ADMIN','KNOWLEDGE_EDITOR')` di `upload`, `process`, `retry`, `labels`, dan
  `reindex`. Hapus `@UseGuards(AdminGuard)` per-method yang dobel. `uploaded_by` diambil dari principal, bukan
  dari body. Web: tombol upload dan relabel disembunyikan untuk role lain.
- **`resend-forward`:** `@Roles(...CONVERSATION_ACTION_ROLES)`.
- **Service token:** dibandingkan dengan `timingSafeEqual`.
- **Startup:** tidak perlu diubah. `packages/config/src/index.ts` sudah mewajibkan `JWT_SECRET` minimal 16
  karakter dan `AI_SERVICE_TOKEN` tidak kosong, dan di produksi menolak `JWT_SECRET` serta `ADMIN_PASSWORD`
  bawaan `.env.example`. Temuan audit nomor 7 keliru.
- **Test:** spec RBAC per endpoint × role, mengikuti pola `rules/rule-policy.rbac.spec.ts`, termasuk kasus service
  token ditolak di endpoint ber-`@Roles` dan bearer ditolak di endpoint khusus worker.

### Tahap 1 — Department di akun dan principal yang selalu segar

**Data**
- Migrasi 027: `admin_users.departments text[] NOT NULL DEFAULT '{}'`.
  - CHECK: setiap elemen ada di `SALES`, `HR`, `SUPPLIER`, `JOB`, `EXIM`.
  - CHECK: `role <> 'SUPER_ADMIN' OR departments = '{}'`.
- Konstanta `ADMIN_DEPARTMENTS` (kategori tanpa `OTHERS`) di `apps/api/src/auth/departments.ts`, diturunkan
  dari `MESSAGE_CATEGORIES`. Tidak di `packages/shared`, karena paket itu dipakai lewat `dist` dan dibakar ke image
  Docker; web cukup menurunkannya dengan cara yang sama di Tahap 6.

**Principal**
- `AdminGuard` membaca `admin_users` per request (`id`, `status='ACTIVE'`, `role`, `departments`) setelah token
  diverifikasi. Role dan department yang dipakai adalah yang ada di database, bukan di token. Dengan begitu:
  - user yang di-DISABLE langsung tertolak (401);
  - perubahan role dan department langsung berlaku tanpa login ulang.
- Biaya: satu kueri primary key per request. Cukup tanpa cache untuk skala sekarang.
- Helper `scopeOf(principal)` → `{ all: true }` atau `{ all: false, categories: [...] }`. Service token dianggap
  `{ all: true }`.
- `GET /auth/me` mengembalikan `departments`.

### Tahap 2 — Batasi percakapan

- Satu helper SQL di `reporting/conversation-category.sql.ts`, misalnya
  `conversationInScope(alias, param)`, di atas `conversationCategoryJoins`. Untuk user ber-department: kategori
  percakapan harus ada di daftarnya; percakapan `OTHERS` dan yang belum punya kategori **tidak** termasuk.
- Diterapkan di:
  - `ConversationHistoryService.list` (termasuk pencarian nomor dan `manual_only`), `detail`;
  - `ConversationExportService.export`;
  - `observability conversations/:id/model-calls`;
  - takeover, reply, close, dan resend-forward;
  - daftar "Manually labelled" (`manually-labelled-conversations`), yang terbuka untuk semua role.
  - Endpoint label dan undo label **tidak** dicek: keduanya SUPER_ADMIN saja, yang selalu tanpa batas. Kalau hak
    aksesnya dibuka untuk role lain, tambahkan `history.assertVisible` di sana.
- Implementasi: `channels/conversation-scope.ts` (`assertConversationVisible`, `scopeParameter`).
  `ConversationHistoryService.list` mewajibkan `scope`, jadi daftar tidak bisa dibaca tanpa memutuskan scope-nya.
- Di luar scope → 404 dengan pesan yang sama seperti id yang tidak ada.
- Konsekuensi yang perlu diketahui: kalau percakapan yang sedang di-takeover pindah ke department lain karena
  label manual, agent lama kehilangan akses. Percakapan tetap TAKEN_OVER sampai ditutup oleh user yang memegang
  department barunya atau user tanpa batas.

### Tahap 3 — Batasi laporan

- `reporting/summary` dan `reporting/overview` menerima scope dan memfilter lewat helper yang sama. Hitungan di
  `operations-overview.service.ts` yang belum lewat `conversationFactsCte` (misalnya baris 78–79 dan 126) ikut
  difilter.
- `reporting/model-usage`: 403 untuk user ber-department.
- Implementasi: tiap kueri punya dua versi. Versi untuk user tanpa batas tetap sama seperti sebelumnya. Versi
  ber-department memfilter `facts.category`, atau memakai `conversationInScopeSql` untuk hitungan per pesan.
  Pesan atau percakapan yang belum terklasifikasi tidak dihitung untuk user ber-department.
- Bagi user ber-department, daftar kategori hanya berisi department-nya dan rincian OTHERS kosong. Respons
  `summary` dan `overview` membawa `departments` (null kalau tanpa batas) untuk dipakai web di Tahap 6. Jumlah job
  di antrean worker tetap global karena bukan data pelanggan.
- Sampai Tahap 6, user ber-department melihat kartu "Model usage unavailable" di halaman Reporting.

### Tahap 4 — Batasi knowledge dan PIC

- Knowledge `GET`, `chunks`, dan `download-url`: user ber-department hanya melihat dokumen dengan department di
  daftarnya, ditambah `GENERAL`. Di luar scope → 404.
- Knowledge tulis: department dokumen (yang lama dan yang baru) harus ada di daftar user. Dokumen tanpa department
  atau `GENERAL` hanya untuk user tanpa batas.
- RAG dan classifier **tidak** dibatasi: bot tetap memakai semua knowledge.
- PIC `GET`: user ber-department hanya melihat kontak, routing, dan desk di kategorinya.
- Implementasi: `knowledge/knowledge-scope.ts` (`readableDepartments`, `assertDocumentReadable`,
  `assertDocumentWritable`, `assertDepartmentWritable`). Dokumen di luar scope → 404. Dokumen yang terlihat
  tetapi bukan miliknya (GENERAL) → 403 saat diubah. Upload dan perubahan label ke department lain, GENERAL,
  atau tanpa department → 403, dicek sebelum berkas disimpan.
- `process` dipanggil worker dengan service token, jadi tetap tanpa batas. Archive, restore, dan delete sudah
  SUPER_ADMIN saja sehingga tidak perlu cek scope.
- PIC difilter di `pic.controller.ts` per `category` untuk keempat bagian respons (`data`, `routing`,
  `routing_keys`, `destinations`).
- Sampai Tahap 6, form upload di web belum mewajibkan department, jadi editor ber-department yang mengunggah
  tanpa memilih department mendapat pesan 403 dari server.

### Tahap 5 — Manajemen user

**API (SUPER_ADMIN)**
- `GET /api/v1/admin-users`
- `POST /api/v1/admin-users`: email, nama, role, departments, password awal (min. 12 karakter)
- `POST /api/v1/admin-users/:id/update`: nama, role, departments
- `POST /api/v1/admin-users/:id/disable` dan `:id/enable`
- `POST /api/v1/admin-users/:id/reset-password`

**Aturan**
- Tidak bisa men-disable atau menurunkan role diri sendiri.
- Harus selalu tersisa minimal satu SUPER_ADMIN aktif.
- Email unik (case-insensitive).
- Setiap perubahan dicatat di tabel audit baru `admin_user_audit` (siapa, kapan, sebelum/sesudah, tanpa
  password).

**Login**
- Pembatasan percobaan sederhana di memori per email dan per IP (misalnya 10 gagal per 15 menit), menjawab 429.

**Implementasi**
- Migration `028_admin_user_audit.sql`: tabel `admin_user_audit`, kolom `admin_users.password_changed_at`, dan
  unique index `lower(email)`.
- `admin-users/` (service, controller, module). Semua endpoint `SUPER_ADMIN`, termasuk daftar user. Setiap
  perubahan dan baris auditnya ada dalam satu transaksi. Audit tidak pernah menyimpan password atau hash-nya.
- Super admin dikunci (`FOR UPDATE`) selama perubahan yang bisa mengurangi jumlahnya. Melanggar aturan
  "minimal satu" → 409. Disable diri sendiri, mengubah role sendiri, atau super admin dengan department → 400.
  Email dobel → 409.
- Reset password mengakhiri sesi lama: AdminGuard dan `/auth/me` menolak token yang `iat`-nya tidak lebih baru
  dari detik `password_changed_at`. Waktu reset diambil dari jam API (yang juga mencap token), bukan jam database.
- `auth/login-throttle.ts`: 10 gagal per email dan 50 gagal per alamat klien dalam 15 menit → 429 dengan
  `retry_after_seconds`. Batas per alamat dibuat lebih longgar karena di belakang reverse proxy semua klien
  terlihat dengan alamat proxy. Login sukses menghapus hitungan email itu. Hitungan hilang saat API restart.

### Tahap 6 — Web

- Ikuti skill `intec-ui`.
- Settings → **Users** (SUPER_ADMIN): tabel user, dialog buat/edit (role dan multi-select department), disable,
  dan reset password.
- Shell dan Settings menampilkan department user yang login.
- Inbox, Reporting, Knowledge, dan PIC menampilkan empty state yang menyebut department-nya, misalnya "Belum ada
  percakapan SALES".
- Tab model usage dan aksi draft rule disembunyikan sesuai §2. Server tetap menjadi penjaga utama.

**Implementasi**
- Celah yang ditemukan saat Tahap 6: aturan §2 "draft rule hanya untuk RULE_EDITOR tanpa department" belum dijaga
  server. Sekarang `auth/unscoped-only.guard.ts` dipasang di kelima endpoint draft (`drafts`, `save`, `validate`,
  `simulate`, `discard`) dan menjawab 403 untuk akun ber-department.
- Web: `src/departments.ts` (helper murni + tes) dipakai di semua halaman. `capabilitiesFor(role, limited)` membuat
  RULE_EDITOR ber-department hanya bisa membaca rule.
- Settings → **Users** (`pages/settings/users-card.tsx`, `user-dialogs.tsx`, aturan form di `admin-users.ts` + tes):
  tab hanya untuk SUPER_ADMIN. Disable tidak ditawarkan untuk akun sendiri atau super admin aktif terakhir. Reset
  password akun sendiri langsung logout.
- Sidebar menampilkan "Role · SALES, EXIM" untuk akun ber-department. Settings → Account menampilkan department.
- Empty state Conversations, Reporting, Knowledge, dan PIC menyebut department-nya. Kartu model usage disembunyikan.
- Knowledge: form upload dan edit label hanya menawarkan department milik akun. Menu aksi tidak muncul untuk dokumen
  GENERAL atau dokumen department lain.

## 4. Pengujian

- Unit dan integration spec per tahap, dengan matriks endpoint × role × (tanpa batas / satu department / dua
  department).
- Kasus wajib:
  - user SALES tidak bisa membuka, mengekspor, take over, atau mencari percakapan HR, termasuk lewat pencarian
    nomor;
  - percakapan yang dilabel ulang SALES → HR pindah dari list SALES ke list HR;
  - user yang di-DISABLE langsung tertolak dengan token lamanya;
  - laporan user SALES sama dengan laporan user tanpa batas yang difilter SALES.
- Smoke test manual di Playground dan dashboard sesuai `docs/SMOKE-TEST.md`.

## 5. Rilis

- Tahap 0 dirilis sendiri lebih dulu.
- Migrasi 027 aman untuk data lama: semua akun yang ada mendapat `departments = '{}'` (tanpa batas), jadi tidak
  ada yang kehilangan akses saat rilis.
- Setelah Tahap 5 tersedia, SUPER_ADMIN membuat akun department dan mengisi department akun yang sudah ada.
