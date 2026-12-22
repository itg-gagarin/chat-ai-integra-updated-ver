# Auto deploy saat push ke GitHub (rencana kerja)

Pemilik rencana: PM (Claude, sesi utama). Pelaksana: agent. Dibuat: 2026-10-29.

## 1. Keputusan user (2026-10-29)

| Topik | Keputusan |
|---|---|
| Pemicu | Push ke **`main`** saja (plus tombol manual `workflow_dispatch`). Tidak dipicu pull request. |
| Akses server | **Self-hosted runner** GitHub Actions di server produksi `orchestrator` (koneksi keluar saja; tidak membuka SSH ke internet). |
| Gerbang test | **Tidak ada**: setiap push ke main langsung di-deploy. |
| Langkah deploy | Di `/opt/chat-ai-integra`: pull kode terbaru, lalu `make build-prod`. |

## 2. Spesifikasi

### 2.1 Workflow `.github/workflows/deploy.yml`
- `on: push: branches: [main]` dan `workflow_dispatch`. **Tidak** ada pemicu `pull_request`/`pull_request_target`
  (fork tidak boleh bisa menjalankan kode di runner produksi).
- `runs-on: [self-hosted, linux, integra-prod]` (label khusus, supaya job hanya jalan di runner produksi).
- `concurrency: { group: deploy-production, cancel-in-progress: false }` — deploy berurutan, tidak saling potong.
- `permissions: contents: read`.
- Tidak memakai `actions/checkout`: deploy terjadi di salinan kerja produksi `/opt/chat-ai-integra` (bisa diubah
  lewat env/variable `DEPLOY_DIR`, default `/opt/chat-ai-integra`).
- Langkah (bash, `set -euo pipefail`):
  1. Masuk `DEPLOY_DIR`, tampilkan commit sekarang.
  2. Tolak deploy bila ada perubahan lokal pada file yang di-track (`git status --porcelain --untracked-files=no`
     tidak kosong) — jangan menimpa perubahan di server; pesan error jelas.
  3. `git fetch origin main` lalu `git merge --ff-only origin/main` (bukan reset paksa). Bila tidak bisa
     fast-forward → gagal dengan pesan jelas.
  4. `make build-prod`.
  5. Health check API (mis. `curl -fsS --retry 10 --retry-delay 3 http://127.0.0.1:<API_PORT>/health`, port dari
     `.env` atau default 3000) dan `pm2 status` sebagai ringkasan.
  6. Ringkasan di `$GITHUB_STEP_SUMMARY`: commit sebelum → sesudah, hasil health check.
- Bila langkah gagal, job merah di GitHub (notifikasi bawaan GitHub).

### 2.2 Perbaikan `make build-prod` (Makefile)
- `pm2 start ecosystem.config.js` diganti `pm2 startOrReload ecosystem.config.js --update-env` (memulai bila belum
  jalan, me-restart bila sudah — supaya kode baru benar-benar aktif), diikuti `pm2 save`.
- `pnpm install` → `pnpm install --frozen-lockfile` (server tidak boleh mengubah `pnpm-lock.yaml`; lockfile yang
  berubah membuat `git merge --ff-only` berikutnya gagal karena working tree kotor).
- Urutan lain tetap: install → migrate → build (termasuk `@integra/shared` lewat `pnpm -r build`) → pm2.
- Pastikan perubahan ini tidak merusak penggunaan manual `make build-prod`.

### 2.3 Dokumentasi `docs/DEPLOY.md` (baru) — panduan langkah demi langkah untuk user
- Memasang self-hosted runner di `orchestrator`: GitHub repo → Settings → Actions → Runners → New self-hosted
  runner (Linux x64), label `integra-prod`, dipasang sebagai service **dengan user yang sama yang menjalankan pm2
  dan memiliki `/opt/chat-ai-integra`** (`sudo ./svc.sh install <user>`), alasannya (daftar proses pm2 per user).
- PATH service runner harus memuat `node` (`/usr/local/bin/node`), `pnpm`, `pm2`, `git`, `make` (cara mengecek dan
  mengatur `.path`/`.env` runner).
- Akses `git fetch` dari server ke GitHub (deploy key read-only atau token), cara mengecek.
- Prasyarat `.env` produksi yang sudah tercatat: `NODE_ENV=production` (balasan agen take over), `GOOGLE_OAUTH_*`,
  `MEDIA_URL_ALLOWED_HOSTS` opsional.
- Keamanan: repo sebaiknya private; jangan menambah workflow yang dipicu pull request di runner ini; runner hanya
  untuk deploy.
- Cara memicu manual (Actions → Deploy → Run workflow), melihat log, dan rollback (checkout commit sebelumnya di
  server lalu `make build-prod`, atau revert di main lalu push).

## 3. Kriteria selesai
- YAML valid (parse dengan parser YAML; bila tersedia, `actionlint`).
- `make -n build-prod` menampilkan urutan baru.
- Tidak ada perubahan pada kode aplikasi. Tidak dijalankan ke produksi oleh agent.

## 4. Status

| Langkah | Status | Catatan |
|---|---|---|
| Spesifikasi | selesai (2026-10-29) | |
| Implementasi (agent) | selesai (2026-10-29) | `.github/workflows/deploy.yml`, `make build-prod` (startOrReload + `pm2 save` + `--frozen-lockfile`), `docs/DEPLOY.md`, tautan di README. Tambahan agent: tolak bila server tidak di branch main atau punya commit yang tidak ada di GitHub; health check mewajibkan `"status":"ok"`. |
| Review PM | **lulus** (2026-10-29) | YAML valid; `make -n build-prod` sesuai; format `/health` cocok; `db:migrate` tidak bergantung hasil build. Catatan: jangan set `NODE_ENV=production` di environment runner (`.env` runner) — `pnpm install` akan melewati devDependencies dan build gagal; cukup di `.env` aplikasi. |
| Pasang runner di server | selesai (2026-10-29) | Sebagai root di `/home/actions-runner` (di luar repo), nama + label `integra-prod`, service systemd `actions.runner.rizaldwi1922-chat-ai-integra.integra-prod`. `config.sh`/`run.sh` sebagai root butuh `RUNNER_ALLOW_RUNASROOT=1`; service tidak. |
| Commit | selesai (`9a75629`) | Ikut: `*.tsbuildinfo` dikeluarkan dari git + `.gitignore` (setiap build menulis ulang file itu sehingga server selalu kotor). Tanpa `channels.controller.ts` dan `ui-reference/`. |
| Deploy pertama | **berhasil** (2026-10-29) | Deploy #1 dari push `9a75629`, 1m 27s, hijau. |
