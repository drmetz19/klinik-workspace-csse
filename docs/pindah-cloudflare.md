# Pindah dari Supabase + Vercel ke Neon + Cloudflare

Status: kode siap (cabang `claude/project-thread-kllxaa`). Produksi lama tetap di Vercel + Supabase
sampai cut-over disetujui pemilik. Jangan merge ke `main` sebelum cut-over (Vercel auto-deploy).

| Lapisan | Dulu | Sesudah |
|---|---|---|
| Database | Supabase Postgres (project `workspace`, Seoul) | Neon Free (Singapore) lewat Hyperdrive, nanti VPS |
| Login | Supabase Auth (GoTrue) | `IDENTITY_PROVIDER=native`: hash bcrypt di `local_identities` + Google OAuth langsung |
| Berkas | Supabase Storage `csse-documents` | R2 `workspacedrmetz-documents` (binding `CSSE_DOCUMENTS`), path sama |
| Hosting + cron | Vercel + `vercel.json` | Worker `workspacedrmetz` (OpenNext) + Cron Triggers di `cloudflare/worker.ts` |

Skema tidak berubah: `db/migrations` + `pnpm db:migrate` sudah Postgres biasa, RLS lewat role `csse_app_user`.
Sesi, undangan, lockout dan audit tetap di app; provider hanya memverifikasi identitas.

## 1. Backup (laptop pemilik)
File env (diisi pemilik, tidak lewat chat), mis. `C:\project ai\backup\workspacedrmetz-supabase.env`:
`SUPABASE_DB_URL=` (Session pooler / direct), `SUPABASE_URL=`, `SUPABASE_SERVICE_ROLE_KEY=`.

```powershell
$B = "C:\project ai\backup\workspacedrmetz-2026-11-28"
pg_dump --schema-only -d $env:SUPABASE_DB_URL -f "$B\schema.sql"
pg_dump --data-only -Fc -n public -n auth -d $env:SUPABASE_DB_URL -f "$B\data.dump"
$env:ENV_FILE="C:\project ai\backup\workspacedrmetz-supabase.env"; $env:OUT_DIR=$B; pnpm storage:backup
```
Plus `vercel-env-names.txt` dan `README.txt` (jumlah baris per tabel, jumlah file).

## 2. Database baru
Dipakai (2026-11-29): backup JSON `C:\project ai\backup\workspace-2026-11-27` (terbukti identik dengan
Supabase live). Neon project `workspacedrmetz` (id `mute-breeze-61560717`), R2 `workspacedrmetz-documents`.
```powershell
pnpm db:migrate
$env:BACKUP_DIR="C:\project ai\backup\workspace-2026-11-27"; pnpm import:json   # tabel Workspace + hash sandi
$env:OUT_DIR=$env:BACKUP_DIR; pnpm storage:to-r2
```
Alternatif bila ada `pg_dump`:
```powershell
# DATABASE_URL = Neon direct connection string
pnpm db:migrate
pg_restore --data-only -n public --no-owner --disable-triggers --exclude-table=schema_migrations -d $env:DATABASE_URL "$B\data.dump"
pnpm import:identities      # butuh SUPABASE_DB_URL + DATABASE_URL
```
Lalu `setval` sequence (bila ada) dan cocokkan jumlah baris per tabel dengan README backup.
Catatan: tabel audit append-only memakai trigger; `--disable-triggers` butuh pemilik tabel (role owner Neon).

## 3. Cloudflare
```powershell
npx wrangler r2 bucket create workspacedrmetz-documents
npx wrangler hyperdrive create workspacedrmetz-db --connection-string="<Neon direct URL>"   # id → wrangler.jsonc
pnpm storage:to-r2           # OUT_DIR=$B
npx wrangler secret bulk "C:\project ai\backup\workspacedrmetz-worker-secrets.json"
```
Secret: `DATABASE_URL` (cadangan bila Hyperdrive tidak ada), `CRON_SECRET`, `STORAGE_SIGNING_SECRET`,
`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `CSSE_BOOTSTRAP_OWNER_EMAIL`, dan bila dipakai
`EMAIL_PROVIDER`/`SMTP_USER`/`SMTP_PASS`, `AI_PROVIDER`/`ANTHROPIC_API_KEY`.
Google Cloud Console → OAuth client → tambahkan redirect URI `https://<host>/api/auth/google/callback`
untuk host workers.dev dan domain akhir.

Build lewat Workers Builds (Git) atau `pnpm cf:deploy` dari Linux/WSL; build Windows pernah gagal.

## 4. Uji di workers.dev, lalu cut-over atas izin pemilik
Login password (akun lama), login Google Owner, unggah + buka berkas, Ask AI, cron (`wrangler tail`).
Cut-over: backup data akhir, impor ulang ke Neon, arahkan domain/APP_URL, Vercel build dimatikan (bukan dihapus).
