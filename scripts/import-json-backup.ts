/**
 * Loads the Workspace (CSSE) tables from a JSON backup folder (db-json/<table>.json, one array of
 * row objects per table, as written by the 2026-11-27 Supabase backup) into a freshly migrated
 * database, and moves Supabase password hashes (auth/auth_users.json) into local_identities.
 * Other apps' tables in the same backup (wmc_*, ebook_*, ql_*, ...) are ignored.
 *
 *   DATABASE_URL=<Neon direct URL> BACKUP_DIR="C:\project ai\backup\workspace-2026-11-27" pnpm import:json
 *   (or ENV_FILE=<file with DATABASE_URL>)
 *
 * Refuses to run when the target already has users. Runs in one transaction. Prints counts only.
 */
import fs from 'node:fs'
import path from 'node:path'
import postgres from 'postgres'
import { loadEnv } from './env'

loadEnv(process.env.ENV_FILE ?? '.env.local')

// FK order. `later` columns reference rows of the same table or a table loaded later: they are
// inserted as null and filled in by a second pass.
const TABLES: { name: string; later?: string[] }[] = [
  { name: 'roles' },
  { name: 'divisions', later: ['manager_user_id'] },
  { name: 'categories' },
  { name: 'users', later: ['invited_by'] },
  { name: 'branches' },
  { name: 'sessions' },
  { name: 'auth_tokens' },
  { name: 'local_identities' },
  { name: 'email_outbox' },
  { name: 'drive_sources' },
  { name: 'documents', later: ['supersedes_document_id'] },
  { name: 'document_suggestions' },
  { name: 'permissions' },
  { name: 'access_requests' },
  { name: 'meeting_minutes' },
  { name: 'meeting_action_items' },
  { name: 'purchase_orders' },
  { name: 'purchase_order_items' },
  { name: 'goods_movements' },
  { name: 'po_counters' },
  { name: 'agent_tokens' },
  { name: 'audit_events' },
]
/** Rows the migrations seed; replaced by the backup's rows (same names, original ids). */
const SEEDED = ['branches', 'categories', 'divisions']

function readRows(dir: string, table: string): Record<string, unknown>[] {
  const file = path.join(dir, 'db-json', `${table}.json`)
  if (!fs.existsSync(file)) throw new Error(`missing ${file}`)
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
  const rows = Array.isArray(parsed) ? parsed : (parsed as { rows?: unknown[] }).rows
  if (!Array.isArray(rows)) throw new Error(`${table}.json is not an array of rows`)
  return rows as Record<string, unknown>[]
}

async function main() {
  const url = process.env.DATABASE_URL
  const dir = process.env.BACKUP_DIR
  if (!url || !dir) throw new Error('DATABASE_URL and BACKUP_DIR must be set')
  const sql = postgres(url, { max: 1, onnotice: () => {} })
  try {
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from users`
    if (n > 0) throw new Error(`target already has ${n} users; refusing to import twice`)
    const report: string[] = []
    await sql.begin(async (tx) => {
      for (const t of SEEDED.slice().reverse()) await tx.unsafe(`delete from ${t}`)
      for (const t of TABLES) {
        const rows = readRows(dir, t.name)
        if (!rows.length) { report.push(`${t.name}=0`); continue }
        const first = rows.map((r) => { const c = { ...r }; for (const col of t.later ?? []) c[col] = null; return c })
        const conflict = t.name === 'roles' ? 'on conflict do nothing' : ''
        const res = await tx.unsafe(
          `insert into ${t.name} select * from json_populate_recordset(null::${t.name}, $1::json) ${conflict}`,
          [first as never],
        )
        for (const col of t.later ?? []) {
          const pk = (await tx<{ col: string }[]>`
            select a.attname as col from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
            where i.indrelid = ${t.name}::regclass and i.indisprimary`)[0].col
          await tx.unsafe(
            `update ${t.name} t set ${col} = s.${col} from json_populate_recordset(null::${t.name}, $1::json) s
             where t.${pk} = s.${pk} and s.${col} is not null`,
            [rows as never],
          )
        }
        report.push(`${t.name}=${res.count}/${rows.length}`)
      }

      // Supabase Auth password hashes → local_identities (bcrypt, verified by IDENTITY_PROVIDER=native).
      const authFile = path.join(dir, 'auth', 'auth_users.json')
      const authUsers = JSON.parse(fs.readFileSync(authFile, 'utf8')) as { email?: string; encrypted_password?: string; updated_at?: string; deleted_at?: string | null }[]
      let hashes = 0
      for (const u of authUsers) {
        if (!u.email || u.deleted_at || !u.encrypted_password?.startsWith('$2')) continue
        await tx`
          insert into local_identities (email, password_hash, updated_at)
          values (${u.email.toLowerCase()}, ${u.encrypted_password}, ${u.updated_at ?? new Date().toISOString()})
          on conflict (email) do update set password_hash = excluded.password_hash`
        hashes++
      }
      report.push(`auth_users=${authUsers.length}, password hashes imported=${hashes}`)
    })
    const [m] = await sql<{ users: number; with_pw: number }[]>`
      select (select count(*)::int from users) as users,
             (select count(*)::int from users u join local_identities l on l.email = u.email) as with_pw`
    console.log(report.join('\n'))
    console.log(`users: ${m.users}, users with a password: ${m.with_pw}`)
  } finally {
    await sql.end({ timeout: 5 })
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
