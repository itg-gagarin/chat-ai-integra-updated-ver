# Deploy produksi

Produksi berjalan di server `orchestrator`, salinan kerja `/opt/chat-ai-integra`, dengan pm2
(`ecosystem.config.js`: `integra-api` dan `integra-worker`, keduanya membaca `/opt/chat-ai-integra/.env`).

Setiap push ke `main` otomatis di-deploy oleh workflow [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml).
Workflow itu berjalan di **self-hosted runner** GitHub Actions yang dipasang di `orchestrator`. Runner hanya membuat
koneksi keluar ke GitHub; tidak ada port SSH yang perlu dibuka ke internet. Tidak ada gerbang test: setiap push ke
`main` langsung naik ke produksi.

Yang dilakukan workflow, berurutan (deploy tidak pernah berjalan bersamaan):

1. Masuk ke `/opt/chat-ai-integra` (bisa diganti lewat repository variable `DEPLOY_DIR`).
2. Menolak deploy bila salinan kerja tidak berada di branch `main`, atau ada perubahan lokal pada file yang di-track.
   Perubahan di server tidak pernah ditimpa.
3. `git fetch origin main` lalu `git merge --ff-only origin/main` (bukan reset paksa).
4. `make build-prod`: `pnpm install --frozen-lockfile` → `pnpm db:migrate` → `pnpm build` →
   `pm2 startOrReload ecosystem.config.js --update-env` → `pm2 save`.
5. Health check `http://127.0.0.1:<API_PORT>/health` (port dari `.env`, default 3000), harus menjawab
   `"status":"ok"`, lalu `pm2 status`.
6. Ringkasan di halaman run (commit sebelum → sesudah, hasil health check).

Bila satu langkah gagal, job merah dan GitHub mengirim notifikasi kegagalan bawaan ke orang yang mem-push.

`make build-prod` tetap bisa dijalankan manual di server seperti sebelumnya.

## Pemasangan satu kali di `orchestrator`

Lakukan semua langkah di bawah sebagai admin server. Ganti `<user>` dengan user Linux yang **menjalankan pm2 dan
memiliki `/opt/chat-ai-integra`** (cek dengan `ls -ld /opt/chat-ai-integra` dan `ps aux | grep "[G]od Daemon"`,
kolom pertama adalah user daemon pm2).

### 1. Pastikan salinan kerja siap

```bash
sudo -u <user> -H bash -lc 'cd /opt/chat-ai-integra && git status && git rev-parse --abbrev-ref HEAD'
```

- Harus berada di branch `main` dan tidak ada file yang di-track berubah. Bila `pnpm-lock.yaml` tercatat berubah
  (sisa `pnpm install` lama tanpa `--frozen-lockfile`), lihat dulu `git diff pnpm-lock.yaml`, lalu kembalikan dengan
  `git checkout -- pnpm-lock.yaml`. Perubahan lain: commit ke repo lewat jalur biasa, atau buang setelah yakin tidak
  dibutuhkan. Selama salinan kerja kotor, auto deploy menolak berjalan.
- File yang tidak di-track (mis. `.env`, `node_modules/`, `dist/`) tidak masalah.

### 2. Pastikan server bisa `git fetch` dari GitHub

Runner tidak memakai token GitHub untuk mengambil kode; ia memakai credential git milik `<user>` di server. Cek:

```bash
sudo -u <user> -H git -C /opt/chat-ai-integra remote -v
sudo -u <user> -H git -C /opt/chat-ai-integra fetch origin main
```

Bila `fetch` berhasil tanpa meminta password, langkah ini selesai. Bila tidak (repo private), pilih salah satu:

- **Deploy key read-only (disarankan)**:
  ```bash
  sudo -u <user> -H ssh-keygen -t ed25519 -f ~<user>/.ssh/integra_deploy -N "" -C "orchestrator deploy"
  sudo -u <user> -H cat ~<user>/.ssh/integra_deploy.pub
  ```
  Tempel kunci publik di GitHub: repo → **Settings → Deploy keys → Add deploy key**, **jangan** centang
  "Allow write access". Lalu tambahkan ke `~<user>/.ssh/config`:
  ```
  Host github.com
    IdentityFile ~/.ssh/integra_deploy
    IdentitiesOnly yes
  ```
  dan ganti remote ke SSH:
  ```bash
  sudo -u <user> -H git -C /opt/chat-ai-integra remote set-url origin git@github.com:rizaldwi1922/chat-ai-integra.git
  sudo -u <user> -H ssh -T git@github.com            # jawab "yes" untuk host key; pesan "successfully authenticated" = OK
  sudo -u <user> -H git -C /opt/chat-ai-integra fetch origin main
  ```
- **Fine-grained personal access token**: hanya repo ini, permission *Contents: Read-only*, simpan lewat credential
  helper milik `<user>` (`git config --global credential.helper store`, lalu satu kali `git fetch` dan isi token
  sebagai password). Token ini punya masa berlaku; deploy akan gagal di langkah fetch ketika token kedaluwarsa.

Jangan menaruh token atau private key di repo atau di workflow.

### 3. Pasang runner

1. GitHub repo → **Settings → Actions → Runners → New self-hosted runner**, pilih **Linux** dan **x64**.
2. Di server, sebagai `<user>` (bukan root), jalankan perintah *Download* dari halaman itu di direktori runner,
   misalnya `~<user>/actions-runner`:
   ```bash
   sudo -u <user> -H bash -l
   mkdir -p ~/actions-runner && cd ~/actions-runner
   # ... perintah curl + tar dari halaman GitHub ...
   ```
3. Jalankan perintah *Configure* dari halaman yang sama, tambahkan label `integra-prod`:
   ```bash
   ./config.sh --url https://github.com/rizaldwi1922/chat-ai-integra --token <TOKEN-DARI-HALAMAN> \
     --name orchestrator --labels integra-prod --unattended
   ```
   Token pendaftaran hanya berlaku sebentar dan sekali pakai; jangan disimpan di mana pun. Label `self-hosted` dan
   `Linux` ditambahkan otomatis; workflow memilih runner dengan `[self-hosted, linux, integra-prod]`.
4. Pasang sebagai service **dengan user yang sama yang menjalankan pm2** (keluar dulu dari shell `<user>`):
   ```bash
   cd ~<user>/actions-runner
   sudo ./svc.sh install <user>
   sudo ./svc.sh start
   sudo ./svc.sh status
   ```
   Alasannya: daftar proses pm2 disimpan per user (`~/.pm2`). Bila runner berjalan sebagai user lain (atau root),
   `pm2 startOrReload` akan membuat salinan kedua `integra-api`/`integra-worker` di bawah user itu alih-alih
   me-reload proses yang sedang melayani, dan port API akan bentrok. User yang sama juga dibutuhkan untuk menulis
   ke `/opt/chat-ai-integra` dan memakai credential git dari langkah 2.
5. Di halaman **Settings → Actions → Runners**, runner `orchestrator` harus berstatus **Idle**.

### 4. Pastikan PATH runner memuat node, pnpm, pm2, git, make

Service runner tidak membaca `.bashrc`/`.profile`; PATH-nya diambil dari file `.path` di direktori runner (ditulis
saat `config.sh` dijalankan). Cek di mana tool berada untuk `<user>`, lalu bandingkan dengan `.path`:

```bash
sudo -u <user> -H bash -lc 'command -v node pnpm pm2 git make curl'
cat ~<user>/actions-runner/.path
```

- `ecosystem.config.js` memakai `/usr/local/bin/node`; direktori setiap tool di atas (mis. `/usr/local/bin`, atau
  lokasi global pnpm/npm seperti `~/.local/share/pnpm`) harus ada di `.path`.
- Bila ada yang kurang, edit `.path` (satu baris, format PATH biasa, dipisah `:`), lalu restart service:
  ```bash
  cd ~<user>/actions-runner && sudo ./svc.sh stop && sudo ./svc.sh start
  ```
- Variabel environment tambahan untuk job bisa ditaruh di file `.env` di direktori runner (format `NAMA=nilai`), mis.
  `PM2_HOME=/home/<user>/.pm2` bila pm2 di server memakai lokasi non-default. Restart service setelah mengubahnya.

### 5. Uji dengan menjalankan manual

GitHub repo → **Actions → Deploy → Run workflow** (branch `main`). Buka run-nya dan pastikan:

- langkah *make build-prod* selesai, dan `pm2 status` di langkah *Health check API* menampilkan `integra-api` dan
  `integra-worker` **yang sama** dengan yang terlihat dari `sudo -u <user> -H pm2 status` (bukan salinan baru);
- ringkasan run menampilkan health check `OK`.

Bila `pm2 status` di log kosong atau menampilkan proses dobel, runner berjalan dengan user atau `PM2_HOME` yang
salah: kembali ke langkah 3.4 / 4.

## Prasyarat `.env` produksi

`.env` tidak di-track git dan tidak diubah oleh deploy. Pastikan `/opt/chat-ai-integra/.env` berisi:

- `NODE_ENV=production`: tanpa ini balasan agen dari dashboard (human take over) ditolak. Mode produksi juga membuat
  API menolak start bila `JWT_SECRET` atau `ADMIN_PASSWORD` masih nilai default.
- `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI` (alamat publik API +
  `/api/v1/settings/gmail/callback`, harus terdaftar di OAuth client Google) untuk forward email ke PIC. Setelah
  deploy pertama, hubungkan Gmail di dashboard **Settings → Email pengirim forward**.
  Tiga nilai yang sama juga menyalakan **Masuk dengan Google** di halaman login, lewat redirect URI yang sama:
  tidak ada yang perlu didaftarkan lagi di Google. Yang bisa masuk hanya email yang aktif di Settings → Users.
- `TRUST_PROXY=loopback` kalau ada reverse proxy di server yang sama yang meneruskan `X-Forwarded-For`, supaya
  riwayat masuk dan batas percobaan login melihat alamat tiap orang, bukan alamat proxy.
- Email sebagai kanal pelanggan (opsional, default mati) memakai OAuth client yang sama. Mailbox dihubungkan dan dinyalakan
  di **Settings → Email channel**, bukan di `.env`. `EMAIL_FETCH_INTERVAL_MS` dan `EMAIL_REPLY_NAME` opsional. Mulai
  dari "Read only", isi alamat CC dan domain staf di kartu **Email rules** dan **What email may do**, dan pastikan tidak ada sistem lain (n8n) yang membalas mailbox yang sama sebelum "Live".
- `MEDIA_URL_ALLOWED_HOSTS` (opsional): host tambahan tempat media WhatsApp inbound boleh diunduh; kosong = default,
  lihat `.env.example`.
- `API_PORT` bila API tidak di port 3000 (dipakai juga oleh health check workflow).
- Alarm (opsional, default mati): `ALERTS_ENABLED=true` agar alarm dikirim lewat email dari Gmail yang terhubung di
  Settings. Penerimanya **tidak** diatur di `.env`: isi di dashboard **Settings → Email sender → Alert recipients**
  (hanya SUPER_ADMIN, maksimal 20 alamat). Tanpa `ALERTS_ENABLED=true` alarm hanya dicatat di log
  (`alert_triggered` / `alert_recovered`); bila aktif tetapi daftar kosong, tidak ada email dan log mencatat
  `alert_no_recipients`. Ambang dan jeda bisa diatur: `ALERT_COOLDOWN_MINUTES` (60),
  `ALERT_CHECK_INTERVAL_MS` (300000, dibaca worker), `ALERT_LLM_ERRORS` / `ALERT_LLM_ERRORS_WINDOW_MINUTES` (5 / 15),
  `ALERT_FAILED_JOBS` / `ALERT_FAILED_JOBS_WINDOW_MINUTES` (3 / 15), `ALERT_QUEUE_STUCK_MINUTES` (10),
  `ALERT_FORWARD_FAILED` / `ALERT_FORWARD_FAILED_WINDOW_MINUTES` (3 / 60), `ALERT_DAILY_TOKEN_LIMIT` (kosong = mati).
  Penjelasan tiap variabel ada di `.env.example`.
- `LLM_CALLS_RETENTION_DAYS` (opsional, default 90): umur maksimum baris `llm_calls` (catatan token per panggilan
  model); yang lebih tua dihapus harian oleh worker. Migrasi `022_llm_calls.sql` berjalan otomatis lewat
  `make build-prod`.
- `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` (opsional): biaya AI di halaman Biaya AI. Buat proyek
  di Langfuse (Cloud, atau server sendiri versi 4 ke atas), lalu ambil kuncinya di Settings, API keys. Kosong = halaman
  itu hanya menampilkan jumlah panggilan dan token. Worker mengirim panggilan baru setiap menit: tujuan, model, token,
  waktu, dan ID percakapan. Isi pesan, nama, dan nomor tidak dikirim. Migrasi `040_langfuse_sent.sql` berjalan otomatis.

Perubahan `.env` baru aktif setelah proses di-restart: deploy berikutnya, atau manual
`pm2 startOrReload ecosystem.config.js --update-env` di `/opt/chat-ai-integra`.

## Keamanan

- Runner ini menjalankan kode dari repo **sebagai user produksi, dengan akses ke `.env` produksi**. Siapa pun yang
  bisa push ke `main` bisa menjalankan kode di server. Repo sebaiknya **private**, dan batasi siapa yang punya akses
  write (pertimbangkan branch protection untuk `main`).
- **Jangan** menambah workflow yang dipicu `pull_request` atau `pull_request_target` yang memakai runner ini
  (`self-hosted` / `integra-prod`): kode dari pull request, termasuk dari fork, akan berjalan di server produksi.
- Runner ini hanya untuk deploy. Jangan pakai label `self-hosted`/`integra-prod` untuk test, lint, atau job lain.
- Workflow tidak membutuhkan secret GitHub apa pun; aksesnya ke GitHub hanya `contents: read`.

## Operasional

- **Deploy manual**: Actions → **Deploy** → **Run workflow**. Berguna untuk mengulang deploy yang gagal setelah
  masalahnya diperbaiki, atau me-restart dengan `.env` baru.
- **Melihat log**: Actions → **Deploy** → pilih run → job *Deploy ke produksi*. Ringkasan (commit sebelum/sesudah,
  health check) ada di halaman run. Log aplikasi tetap di server: `pm2 logs integra-api` / `pm2 logs integra-worker`.
- **Runner**: `sudo ./svc.sh status` di direktori runner; log service: `journalctl -u 'actions.runner.*' -f`.
- **Deploy ditolak karena salinan kerja kotor / bukan di `main`**: perbaiki di server (lihat langkah 1), lalu Run
  workflow.

### Rollback

- **Disarankan**: `git revert <commit>` di `main` lalu push. Auto deploy menaikkan hasil revert seperti deploy biasa.
- **Darurat, langsung di server**:
  ```bash
  cd /opt/chat-ai-integra
  git checkout <commit-lama>     # HEAD terlepas dari branch main
  make build-prod
  ```
  Selama server tidak berada di branch `main`, auto deploy **menolak berjalan** (job merah), supaya rollback tidak
  tertimpa push berikutnya. Setelah perbaikan sudah ada di `main`, kembalikan dengan `git checkout main` di server
  lalu Run workflow.
- Migration database tidak ikut di-rollback (migration hanya maju). Rollback kode hanya aman bila kode lama masih
  cocok dengan skema yang sudah termigrasi; bila tidak, perbaiki maju dengan commit baru.
