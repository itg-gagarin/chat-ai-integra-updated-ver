# UI Redesign — INTEC design system (rencana kerja)

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: agent pelaksana per paket kerja.
Dibuat: 2026-10-23. Status terbaru ada di bagian **Status** di bawah.

## 1. Tujuan

Mengganti tampilan dashboard `apps/web` dari tema gelap cyan/indigo ("glass") menjadi tampilan
**INTEC design system** (terang, slate, signal green) persis seperti mockup di `ui-reference/`.

## 2. Keputusan yang sudah diambil (user, 2026-10-23)

| Topik | Keputusan |
|---|---|
| Lingkup | **Restyle dulu.** Semua layar yang ada dibuat mirip mockup, termasuk elemen yang datanya sudah tersedia (pill policy live, pill testing mode, status WhatsApp, inbox 3 panel + panel konteks). Fitur tanpa backend **tidak dibuat** (lihat §9). |
| Bahasa | **Inggris seperti mockup**, sentence case, tanpa emoji, tanpa tanda seru. Semua teks UI diterjemahkan, termasuk pesan error/toast/empty state. Data dari server (balasan bot, isi pesan, catatan policy) **tidak** diterjemahkan. |
| Tema | **Terang + gelap.** Default terang. Toggle tema disimpan di `localStorage` (bungkus try/catch). Token gelap memakai `[data-theme="dark"]` dari design system. |
| Inbox | **3 panel (default) + tabel.** Tombol "Layout" berisi dua opsi: *List* (daftar · thread · panel konteks) dan *Table* (tabel + paging server yang sudah ada). Papan antrian (board) **tidak** dibuat. |

## 3. Sumber referensi

- Mockup: `ui-reference/WA Assistant Console.dc.html` (sumber markup + data contoh per layar).
  Bisa dilihat di browser lewat server statis lokal `http://localhost:8090/WA%20Assistant%20Console.dc.html`
  (prop `startScreen` / `inboxLayout` di skrip `x-dc` menentukan layar awal).
- Design system: `ui-reference/_ds/intec-design-system-*/`
  - `README.md` — aturan visual (WAJIB dibaca semua agent).
  - `tokens/*.css` — token warna (terang + gelap), tipografi, spacing, shape.
  - `fonts/` — Inter 400–700 dan IBM Plex Mono 400–600 (woff2, OFL).
  - `_ds_bundle.js` — komponen asli (Button, Card, StatTile, StatusPill, Segmented, Toggle, Dialog, chart, dll.) dalam bentuk bundle; dibaca untuk detail ukuran/state, **bukan** diimpor ke app.
- Peta layar → file repo: `ui-reference/github.md`.

`ui-reference/` adalah bahan referensi: **jangan diubah, jangan diimpor runtime**. Font yang dipakai app disalin ke `apps/web`.

## 4. Aturan untuk semua agent pelaksana

1. **Jangan commit / push.** PM meninjau diff, user yang memutuskan commit.
2. **Kepemilikan file.** Hanya ubah file yang tercantum di paket kerja Anda. File fondasi
   (`src/index.css`, `tailwind.config.ts`, `src/components.tsx` / `src/ui/**`, `src/shell.tsx`,
   `src/theme.*`) dibekukan setelah WP0 selesai. Butuh perubahan primitif? Tulis di laporan akhir,
   PM yang menugaskannya.
3. **Tanpa perubahan backend**, kecuali yang tertulis eksplisit (hanya WP0: satu endpoint baca status WhatsApp).
4. **Perilaku tidak berubah.** Query, mutasi, validasi, izin peran (SUPER_ADMIN dsb.), paging, URL
   (`/conversations/:id` tetap bisa dibuka langsung), dan alur yang ada harus tetap sama. Ini restyle.
5. **Jangan pernah mengirim pesan WhatsApp atau email sungguhan** dari development. Jangan klik
   Resend forward / Kirim email uji / Close session terhadap data nyata.
6. **Jangan memasukkan password admin** ke browser. Verifikasi visual yang butuh login dilakukan PM.
7. Ikuti README design system: warna "dibelanjakan" (satu tombol hijau *advance* per layar, indigo
   *commit* untuk simpan di dalam card), hairline 1px tanpa shadow, radius 6/8/12, body 13px,
   angka `tabular-nums`, ikon Lucide (`lucide-react` yang sudah ada) 15/16/17px warna muted.
8. Komponen harus berfungsi di tema terang **dan** gelap (pakai token CSS, jangan hex langsung).
9. Responsif: tidak ada scroll horizontal halaman di lebar ≥ 1024px; < 1024px sidebar jadi drawer
   (perilaku drawer sekarang dipertahankan).
10. Aksesibilitas: label/`aria-label` yang ada dipertahankan (diterjemahkan), fokus terlihat (halo hijau).
11. Wajib lulus sebelum lapor selesai:
    - `docker compose exec -T web sh -c "npx tsc --noEmit"`
    - `docker compose exec -T web sh -c "node ../../scripts/node-test.mjs src"` (test yang mengecek teks
      Indonesia boleh diperbarui ke teks Inggris yang baru, bukan dihapus)
12. Laporan akhir: daftar file yang diubah, keputusan desain yang diambil sendiri, hal yang tidak bisa
    dicocokkan dengan mockup, dan permintaan perubahan fondasi (bila ada).

## 5. Paket kerja

### WP0 — Fondasi, shell, login (blocking; satu agent)
File: `apps/web/src/index.css`, `apps/web/tailwind.config.ts`, `apps/web/src/components.tsx` (boleh
dipecah ke `src/ui/*` dengan re-export dari `components.tsx`), `apps/web/src/shell.tsx`,
`apps/web/src/pages/login.tsx`, `apps/web/src/pages/placeholder.tsx`, `apps/web/src/toast.tsx`,
`apps/web/src/main.tsx` (hanya provider tema), aset font di `apps/web/src/assets/fonts/` (atau `public/fonts/`),
file baru tema (`src/theme.tsx`). Backend: satu endpoint baca status WhatsApp (lihat bawah).

Isi:
- Token: salin isi `tokens/*.css` (warna terang+gelap, tipografi, spacing, shape, fokus) ke CSS app;
  font Inter + IBM Plex Mono self-hosted (`@font-face`). Hapus gaya lama (radial gradient, grid
  overlay, `.glass`, `.panel`, `.eyebrow`, `.gradient-text`, `.field` gelap) dan ganti dengan setara INTEC.
- Tailwind: petakan warna/radius/shadow/font-size ke CSS variable (mis. `bg-page`, `bg-card`,
  `text-ink`, `text-muted`, `border-hairline`, `bg-advance`, `text-advance-ink`, `bg-commit`,
  status amber/emerald/red/rose), supaya halaman bisa memakai kelas Tailwind yang mengikuti tema.
- Theme provider: `data-theme` di `<html>`, default `light`, toggle tersimpan di `localStorage`.
- Primitif (API terdokumentasi di JSDoc, dipakai semua WP berikutnya):
  `Button` (advance · commit · secondary · outline · destructive · ghost; size sm/md; icon),
  `IconButton`, `Card` (title, subtitle, icon, actions, footer, padding), `StatTile` (label, value,
  unit, delta, deltaTone, caption, accent), `StatusPill` (tone + dot), `CountBadge`, `Input`
  (icon, compact, label, hint, error, mono), `Select`, `Textarea`, `Toggle`, `Segmented`, `Field`,
  `Dialog`, `ConfirmDialog`, `Tooltip`, `Empty`, `Locked`, `Collapsible`, gaya tabel standar
  (`DataTable` atau kelas tabel + `Pager` 10/20/50 atau sesuai pemakaian), chart berbasis `recharts`
  (`LineChart`, `BarChart`, `DonutChart`) dengan palet kategorikal INTEC.
  Nama ekspor lama (`Badge`, `Card`, `Button`, `Field`, `Input`, `Select`, `Empty`, `Locked`, dsb.)
  **tetap ada** (boleh jadi alias/adapter) agar halaman yang belum dikerjakan tetap terkompilasi.
- Shell: sidebar 228px putih; wordmark "AI ITG" + "WA Assistant"; grup nav **Monitor** (Overview,
  Conversations, Reporting), **Assistant** (Playground, Category routing, Knowledge base),
  **Workspace** (Settings) — tanpa grup Engage. Item aktif `surface-subtle`. Badge hitungan di
  Conversations bila datanya tersedia murah (mis. jumlah perlu tinjauan/forward gagal dari endpoint
  overview yang sudah ada; bila tidak murah, tanpa badge). Footer sidebar: status WhatsApp (titik
  emerald/red + nomor bisnis bila ada), kartu user (inisial, nama, peran), toggle tema, logout.
  Topbar 56px: judul halaman, pill **Policy vN live** (emerald, dari `GET /rules/policy`), pill
  **Testing mode on/off** (dari `GET /settings/testing-mode`). Tanpa lonceng notifikasi (tidak ada
  backend). Drawer mobile dan collapse sidebar dipertahankan.
- Login + placeholder + toast: restyle INTEC, teks Inggris.
- Backend kecil: `GET /api/v1/channels/status` (AdminGuard) → `{ connected, status, last_event_at }`
  dari baris `channel_sessions` terbaru. Unit test-nya ditambahkan. Tanpa perubahan skema.

Kriteria selesai: semua halaman lama tetap terkompilasi dan berjalan; shell, login, dan tema
terang/gelap tampil sesuai mockup; tsc + test web + test API lulus.

### WP1 — Overview + Reporting
File: `pages/overview.tsx`, `pages/reporting.tsx`.
Overview sesuai mockup: baris keterangan + Refresh, 4 StatTile, card "Messages by hour" (line) +
"Categories today" (donut), "Needs attention" + "Latest conversations" (baris 48px, klik membuka
inbox). Reporting: Segmented rentang, StatTile, line per hari, bar per kategori, Export bila sudah
ada. Metrik yang tidak ada datanya (mis. "Taken over", "Median first reply") **tidak ditampilkan** —
jangan isi angka palsu.

### WP2 — Conversations (inbox)
File: `pages/conversations.tsx`, `pages/conversation-detail.tsx`, `pages/conversation-thread.ts`
(+ test), `pages/conversation-export-button.tsx`; komponen inbox baru di `pages/inbox/*`.
- Toolbar: Segmented filter (memetakan filter yang ada: All, Needs review, dan status yang tersedia
  di API — jangan buat filter yang tidak didukung server) + Segmented Layout (List | Table).
- **List (default):** daftar kiri (search, item dengan inisial, nama, waktu, preview, pill kategori +
  pill status), thread tengah (header kontak + pill status, gelembung pesan, pesan sistem sebagai
  chip), panel konteks kanan 300px (AI classification, Routing and delivery, Handover = status
  sesi/PIC saat ini, Contact). Footer thread: banner status sesi (read-only) — **tanpa** composer,
  Take over, Return to AI, quick replies.
- **Table:** tabel + paging server yang sudah ada (state di URL tetap).
- Aksi yang sudah ada dipertahankan dan ditempatkan di panel konteks/header: Export Excel, Close
  session, Resend forward per pesan. Tombol Reclassify **tidak** dibuat.
- `/conversations/:id` membuka layout List dengan percakapan itu terpilih (deep link tetap jalan).
- Paging/filter/search tetap dari server (endpoint yang sama).

### WP3 — Playground + Knowledge base
File: `pages/playground.tsx`, `pages/knowledge.tsx`, `pages/knowledge-labels.tsx`.
Playground dua kolom: "Test as a customer" (chat, sample chips, input + Run) dan card "Decision" +
"Pipeline" (isi dari respons simulasi yang ada). Knowledge: toolbar (search + Upload), StatTile dari
data yang ada, tabel dokumen 44px dengan StatusPill, menu aksi baris sesuai aksi yang sudah ada.

### WP4 — Category routing
File: `pages/rules.tsx`, `pages/rules/*` (+ test), `pages/rules-policy.types.ts` (tipe saja bila perlu).
Bar draft (pill Draft vN, info perubahan, History, Simulate, Publish draft), kolom kiri daftar
kategori (kartu dengan pill kode, nama, PIC), kolom kanan card editor (contoh pesan, Auto-reply,
Forward to, editor lain yang sudah ada: response, product routing, intake, advanced, history,
simulator). Card "Handover to an agent" **tidak** dibuat (tidak ada backend). Semua alur
draft → validate → publish → rollback dan pemblokir perubahan belum disimpan tetap utuh.

### WP5 — Settings
File: `pages/settings.tsx`, `pages/settings/*`, `pages/testing-mode-card.tsx`.
Layout dua kolom dengan tab kiri (mis. *Workspace*: akun, testing mode, career link · *PIC registry*
· *Email sender* (Gmail) · *Account*). PIC registry jadi tabel (Name, Category, Team, WhatsApp,
Email, Priority, Active toggle, aksi edit/hapus sticky) + Dialog edit sesuai mockup, mempertahankan
semua validasi (email wajib, contact share, routing key, duplikat nomor). Card WhatsApp number dari
mockup **hanya** menampilkan data yang tersedia (status dari WP0) — field yang tidak ada di backend
tidak ditampilkan.

### WP6 — QA & konsistensi (PM + satu agent bila perlu)
- Bandingkan tiap layar dengan mockup (terang + gelap, 1440px dan 1024px, drawer < 1024px).
- Sapu teks Indonesia yang tersisa, warna hex langsung, gaya lama yang tertinggal (`glass`,
  `eyebrow`, `muted` lama, gradient).
- `vite build` produksi lulus; ukuran bundle tidak melonjak berlebihan (font woff2 latin saja).

## 5a. Kontrak fondasi (hasil WP0, wajib dipakai WP1–WP5)

> **Sudah digantikan (2026-10-23).** Untuk pengembangan berikutnya pakai skill proyek
> `.claude/skills/intec-ui/` (SKILL.md + references), yang disusun dari kode setelah WP6 dan
> mencakup tambahan WP6 (`ButtonLink`, `loading`, `DropdownMenu`, `ui/category.ts`, `ui/format.ts`,
> `--status-amber-text`, token muted). Bagian di bawah ini disimpan sebagai riwayat.

Semua impor dari `src/components` (re-export dari `src/ui/*`). File fondasi **dibekukan**:
`index.css`, `tailwind.config.ts`, `lib.ts`, `components.tsx`, `ui/*`, `theme.tsx`, `shell.tsx`,
`toast.tsx`, `main.tsx`, `auth.tsx`. Butuh perubahan? Tulis di laporan, jangan ubah sendiri.

**Kelas Tailwind (berbasis CSS variable, ikut tema terang/gelap; modifier opacity jalan, mis. `bg-status-amber/10`):**
- Surface: `bg-page`, `bg-card`, `bg-subtle` (nav aktif, segmen terpilih), `bg-hover` (hover baris), `bg-tint`, `bg-tint-strong`, `bg-ink`
- Teks: `text-ink`, `text-muted`, `text-on-tint`, `text-on-ink`, `text-advance-ink`, `text-commit-ink`
- Garis: `border-hairline`, `border-hairline-strong`
- Brand: `bg-advance`/`hover:bg-advance-hover`, `bg-commit`/`hover:bg-commit-hover`, `sales` (rose)
- Status: `status-amber`, `status-emerald`, `status-red` (mis. `text-status-red`, `bg-status-emerald/10`)
- Ukuran font: `text-display` 32, `text-h1` 24, `text-h2` 20, `text-h3` 16, `text-h4` 14 (sudah termasuk 600 + tracking), `text-body` 13, `text-small` 12, `text-label` 12/500, `text-caption` 11, `text-stat` 24/600; `font-mono` = IBM Plex Mono
- Radius: `rounded-xs` 4, `rounded-sm` 6 (kontrol), `rounded-md` 8 (panel dalam), `rounded-lg` 12 (card), `rounded-xl` 16, `rounded-pill`
- Shadow: `shadow-menu`, `shadow-floating`, `shadow-focus`, `shadow-focus-input`
- Ukuran: `h-control` 32, `h-input` 36, `h-row` 40, `h-topbar` 56, `w-sidebar` 228; `duration-fast` 120ms
- Kelas CSS: `data-table` (+ `data-table-44` / `data-table-48`), `field`, `t-display` … `t-code`, `muted`, `eyebrow` (label 12px muted), `panel`, `scrollbar`
- **Jangan** pakai kelas gelap lama (`text-slate-200`, `text-white`, `border-white/[.07]`, `bg-white/…`, `text-cyan-*`, `bg-[#…]`, `glass`, `gradient-text`). Ada blok pemetaan sementara di akhir `index.css` untuk halaman yang belum dimigrasi; WP6 menghapusnya, jadi halaman Anda harus bersih dari kelas itu.

**Komponen (JSDoc ada di `src/ui/*`):**
- `Button` — `variant` advance · commit · secondary · outline · ghost · destructive (selalu isi `variant`; default commit), `size` sm 28 / md 32 / lg 36, `icon`, `iconRight` (komponen Lucide), `fullWidth`. Satu tombol `advance` (hijau) per layar.
- `IconButton` — `icon`, `label` (wajib, jadi aria-label + tooltip), `variant` outline/ghost, `size` 32/28.
- `Card` — `title`, `subtitle`, `icon`, `actions`, `footer`, `padding` (0 untuk tabel penuh), `spine`, `bodyClassName`. Tanpa props header = lembar polos.
- `StatTile` — `label`, `value`, `unit`, `delta`, `deltaTone` (emerald/red/amber/neutral), `caption`, `accent` (advance/commit/sales/amber/emerald/red/none).
- `StatusPill` — `tone` (neutral/advance/commit/sales/amber/emerald/red), `dot`, `solid`, `title`. `Badge` = adapter lama. `CountBadge` — `count`, `max`, `tone`, `label`.
- Form: `Field` (`label`, `hint`, `error`, `htmlFor`), `Input` (`label`, `hint`, `error`, `icon`, `suffix`, `mono`, `compact`, ref → input), `Textarea`, `Select` (native; `options`, `placeholder`, `compact`), `Toggle` (`checked`, `onChange(next)`, `label`, `hint`, `ariaLabel`), `Segmented` (`value`, `onChange`, `options:[{id,label,count?}]`, `label`, `size`), `Tabs` (`value`, `onChange`, `tabs:[{id,label,badge?}]`).
- `Dialog` (`open`, `title`, `description`, `onClose`, `footer`, `width`, `busy`), `Modal` (adapter), `ConfirmDialog`, `Tooltip`, `Empty` (`title`, `body`, `icon`, `action`), `Alert` (tone info/success/warning/critical), `Locked`, `Collapsible`.
- Tabel: `DataTable<T>` (`columns:[{key,label,align,width,mono,muted,sticky,wrap,render}]`, `rows`, `rowKey`, `onRowClick`, `selectedKey`, `empty`, `rowHeight` 40/44/48, `paginate` klien, `footer`), `Pager` (server paging: `page`, `pageSize`, `total`, `onPageChange`, `onPageSizeChange`, `pageSizes`, `busy`).
- Chart (recharts): `LineChart` (`data`, `xKey`, `series`, `height`, `area`, `format`), `BarChart` (`data:[{label,value,color?}]`, `categorical`, `horizontal`), `DonutChart` (`data`, `size`, `centerLabel`, `centerValue`, `legend`), `CATEGORICAL`, `ChartTooltip`, `ChartLegend`.
- Shell: topbar sudah menampilkan judul halaman → **halaman tidak lagi menampilkan h1/eyebrow/deskripsi besar sendiri** (baris keterangan kecil seperti di mockup boleh). `useFullBleed()` dari `shell.tsx` untuk layar tanpa padding (inbox WP2; tinggi area = `calc(100vh - 56px)`). Tema: `useTheme()` dari `theme.tsx`.

**Peta mockup** (`ui-reference/WA Assistant Console.dc.html`): shell 22–70, Overview 73–126, Inbox 128–376,
Playground 378–446, Category routing 448–526, Knowledge 528–578, Reporting 682–729, Settings 731–849,
data contoh + logika di skrip `x-dc` mulai baris 851 (nama kolom, label status, teks contoh).

## 6. Urutan & paralelisme

```
WP0 (fondasi) ──► review PM ──► WP1 ┐
                                WP2 ├─ paralel (file terpisah) ──► review PM per WP ──► WP6 ──► user review ──► commit
                                WP3 │
                                WP4 │
                                WP5 ┘
```

## 7. Cara PM memverifikasi

- Baca diff tiap WP terhadap §4 (kepemilikan file, tanpa perubahan perilaku/backend).
- Jalankan tsc + test web (dan test API untuk WP0).
- Cek visual di browser pane (user login sekali di browser pane; PM tidak memasukkan password),
  terang + gelap, dibandingkan dengan mockup di `localhost:8090`.
- Temuan dikembalikan ke agent yang sama (SendMessage) sampai lulus.

### Checkpoint git
- Branch kerja: `ui-redesign` (dibuat dari `main` @ 5cab4ad). `main` tidak disentuh; tidak di-push.
- `8a47189` (2026-10-23): WP0, WP1, WP3 + dokumen rencana. WP2/WP4/WP5 belum termasuk.
- Memulihkan satu paket ke checkpoint: `git checkout ui-redesign -- <file paket>`.

### Catatan operasional
- **Dev server tidak hot-reload** perubahan file di bind mount Docker pada Windows. Untuk melihat
  perubahan di browser jalankan `docker compose restart web` (tidak mengubah file, aman saat agent lain bekerja).
- Database lokal kosong: cek visual dengan data memakai data uji sementara di WP6, lalu dihapus.

### Hasil sapuan visual PM (2026-10-23, semua halaman, iframe 1280px + 390px, tema terang + gelap)
- Semua halaman termuat; tombol hijau ≤ 1 per layar; tanpa scroll horizontal kecuali Settings → PIC registry (diperbaiki WP5).
- Kontras tema gelap: bersih; hanya tombol commit "Reconnect" 4,47 (nilai token DS).
- Kontras tema terang: teks muted DS `#64748b` di latar `#f7f8fa` = 4,48 dan di `bg-subtle`/hover ≈ 4,3 (sedikit di bawah WCAG AA 4,5). **Keputusan user (2026-10-23): gelapkan.** Token muted tema terang jadi `#5f6e86` (min 4,72 di semua latar terang; tema gelap tetap) — dititipkan ke agent WP6 sebagai item 9.
- Teks Indonesia yang tersisa di UI berasal dari data server (nama tim "HRD", "Rekrutmen", contoh pesan policy, baris kontak PIC untuk pelanggan) — dibiarkan sesuai keputusan §2.

### Permintaan perubahan fondasi (dikumpulkan, dikerjakan setelah WP1–WP5 agar fondasi tidak berubah saat agent halaman bekerja)
| Dari | Permintaan |
|---|---|
| WP1 | Peta warna kategori bersama (`CATEGORY_TONE`): Overview, Reporting, Playground masing-masing punya salinan sendiri, nada Playground berbeda |
| WP1 | `Button` bisa dirender sebagai router `Link` (`as`/varian link) untuk "See all" di header card |
| WP1 | Ikon `Button` bisa berputar (state loading Refresh) |
| WP3 | Komponen dropdown menu bersama (portal, keyboard) — WP3 membuat `RowMenu` lokal di knowledge.tsx |
| WP3 | `DataTable` menerima className per baris (mis. baris arsip diredupkan) |

## 8. Risiko

| Risiko | Mitigasi |
|---|---|
| Agent paralel mengubah file yang sama | Kepemilikan file per WP; fondasi dibekukan setelah WP0 |
| Restyle tidak sengaja mengubah perilaku | Aturan §4.4, test yang ada harus lulus, review diff PM |
| Terjemahan memecah test yang mengecek teks | Test diperbarui ke teks baru, tidak dihapus |
| Tema gelap terlupa | Token wajib, cek visual dua tema di WP6 |
| Data mockup tidak ada di backend | Elemen tanpa data tidak ditampilkan; tidak ada angka palsu |

## 9. Di luar lingkup (fase berikutnya, butuh backend)

Take over / Return to AI dan balas pelanggan dari dashboard (composer, quick replies, lampiran),
Broadcast (template WhatsApp, audience, opt-out), Contacts (tag, company, owner PIC, export),
Reclassify manual, aturan "Handover to an agent", papan antrian inbox, notifikasi, metrik PIC
follow-up (taken over, median first reply), card WhatsApp number yang bisa diedit (display name,
phone number ID).

## 10. Status

| WP | Agent | Status | Catatan |
|---|---|---|---|
| WP0 Fondasi + shell + login | agent WP0 | **diterima PM** (2026-10-23) | tsc, 67 test web, 1076 test API, vite build lulus. Tambahan: mount `tailwind.config.ts` + `postcss.config.js` di docker-compose. Endpoint baru `GET /channels/status`. `lib.ts` (`cn`) ikut diubah. Cek visual shell (2026-10-23): sidebar 228px, hairline, warna, topbar 56px, pill policy/testing mode, tema gelap + simpan pilihan — sesuai. **Temuan:** komentar CSS berisi `*/` membuang `@font-face` Inter 400 (teks tampil 500) — diperbaiki agent WP0, diverifikasi PM di browser (Inter 400/500/600/700 termuat, teks body memakai 400). |
| WP1 Overview + Reporting | agent WP1 | **diterima PM** (2026-10-23) | Hanya 2 file miliknya; panggilan API + query key identik dengan sebelumnya; bersih dari kelas gelap/hex/teks Indonesia; tampil di browser tanpa scroll horizontal. Dibiarkan sesuai data: tanpa delta, tanpa Export/line per hari di Reporting (API belum ada). Grafik dengan data dicek di WP6. |
| WP2 Conversations | agent WP2 | **diterima PM (kode + sapuan visual)** | Sempat terhenti karena limit sesi, dilanjutkan. Endpoint sama; filter status memakai parameter `status` yang sudah didukung server; Close session jadi satu hook bersama (+ ConfirmDialog), Resend forward + Export tetap; `/conversations/:id` = komponen yang sama. Tampilan dengan data dicek di WP6. |
| WP3 Playground + Knowledge | agent WP3 | **diterima PM (kode)**; cek visual tertunda | Hanya 3 file miliknya; panggilan API, method, dan field FormData upload identik; bersih dari kelas gelap/hex. Perubahan UX yang disengaja: Enter = Run (Shift+Enter baris baru, sebelumnya Ctrl+Enter), chip contoh hanya mengisi input, Upload lewat dialog, kolom Chunks diganti Size (API tidak punya jumlah chunk). Cek visual tertunda: aplikasi sementara blank karena WP4 sedang di tengah edit (`RULES_TABS` belum diekspor). |
| WP4 Category routing | agent WP4 | **diterima PM (kode + sapuan visual)** | Sempat terhenti karena limit sesi, dilanjutkan. Semua panggilan API identik; alur draft/save/check/publish/rollback + pemblokir perubahan tetap; tab Categories · Product routing · Sales intake · Advanced · Simulate · History. Catatan: teks rollback ke API tetap `Kembalikan ke vN` (payload tidak diubah). |
| WP5 Settings | agent WP5 | **diterima PM (kode + visual)** | Sempat terhenti karena limit sesi, dilanjutkan. Panggilan API identik. Bug scroll horizontal PIC registry (checkbox `sr-only` absolut + grid tanpa kolom di < 768px) diperbaiki; diverifikasi PM di 1280/1024/390px, kolom aksi sticky tetap terlihat. Perubahan kecil: Disconnect Gmail pakai ConfirmDialog, error routing_key kini tampil. |
| WP6 QA | PM | **selesai, diterima PM** (2026-10-23) | Tindak lanjut kontras selesai dan diverifikasi PM di browser: 12 layar × terang/gelap tanpa kegagalan WCAG AA (teks), tanpa scroll horizontal; tsc + 80 test web lulus. Token yang sengaja menyimpang dari INTEC demi AA (dikomentari di index.css): muted terang `#5f6e86`, `--status-amber-text` `#b45309` (terang), pill amber 70% hue, commit gelap `#6164f1`. Diketahui: teks link indigo di tema gelap ±3,8 (sudah begitu sebelum redesign). |
| — Semua paket | PM | **selesai, disetujui user** (2026-10-23) | Commit `b315720` di `ui-redesign`, fast-forward ke `main`, di-push. Deploy produksi: `git pull` → `make build-prod` (tanpa dependensi/migrasi baru dari redesign). |
| _Riwayat WP6_ | | | | Diterima: tsc, 80 test web, 1076 test API, build lulus; permukaan API web vs `main` hanya beda `/channels/status` (disengaja) + hook close-session gabungan; tanpa scroll horizontal di 12 layar × 1280/390px; tema gelap bersih. Tindak lanjut (2026-10-23): pill amber 4,43, teks amber "No email…" 3,19, tombol commit gelap 4,47 → dinaikkan ke ≥ 4,5; bersihkan `class="dark"` di index.html + import tak terpakai. Sebelumnya: | QA dengan data uji sementara (6 percakapan, dihapus lagi): inbox 3 panel + deep link, Overview (stat, grafik per jam, donut, daftar), Reporting (stat, bar, tabel) tampil benar. Perapian (agent WP6, mulai 2026-10-23): peta warna kategori bersama, Button-sebagai-link, ikon loading, dropdown menu bersama, `rowClassName` DataTable, format tanggal/waktu ISO 24 jam seragam (sekarang campur "13:19" dan "1:15:26 PM"), hapus blok pemetaan CSS sementara + loading screen auth.tsx. |
