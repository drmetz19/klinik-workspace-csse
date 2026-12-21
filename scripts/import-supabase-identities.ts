/**
 * Copies password hashes from Supabase Auth (auth.users.encrypted_password, bcrypt) into
 * local_identities of the new database, so staff keep their password after IDENTITY_PROVIDER=native.
 * Google-only accounts have no hash and need nothing: Google login matches on email.
 *
 *   SUPABASE_DB_URL=<old Supabase direct URL> DATABASE_URL=<Neon direct URL> pnpm import:identities
 *   (or ENV_FILE=C:\path\to\file.env pnpm import:identities)
 *
 * Prints counts only, never emails or hashes. Safe to rerun: newer hashes in the target win.
 */
import postgres from 'postgres'
import { loadEnv } from './env'

loadEnv(process.env.ENV_FILE ?? '.env.local')

async function main() {
  const source = process.env.SUPABASE_DB_URL
  const target = process.env.DATABASE_URL
  if (!source || !target) throw new Error('SUPABASE_DB_URL and DATABASE_URL must be set')
  const src = postgres(source, { max: 1, onnotice: () => {}, prepare: !/:6543\//.test(source) })
  const dst = postgres(target, { max: 1, onnotice: () => {} })
  try {
    const rows = await src<{ email: string; hash: string; updated_at: Date }[]>`
      select lower(email) as email, encrypted_password as hash, coalesce(updated_at, created_at, now()) as updated_at
      from auth.users
      where email is not null and deleted_at is null and encrypted_password like '$2%'`
    const [{ total }] = await src<{ total: number }[]>`select count(*)::int as total from auth.users where deleted_at is null`
    let written = 0
    await dst.begin(async (tx) => {
      for (const r of rows) {
        const res = await tx`
          insert into local_identities (email, password_hash, updated_at) values (${r.email}, ${r.hash}, ${r.updated_at})
          on conflict (email) do update set password_hash = excluded.password_hash, updated_at = excluded.updated_at
          where local_identities.updated_at < excluded.updated_at`
        written += res.count
      }
    })
    const [{ users, matched }] = await dst<{ users: number; matched: number }[]>`
      select (select count(*)::int from users) as users,
             (select count(*)::int from users u join local_identities l on l.email = lower(u.email)) as matched`
    console.log(`supabase auth.users: ${total}, with password: ${rows.length}, written/updated: ${written}`)
    console.log(`CSSE users: ${users}, with a password in local_identities: ${matched} (the rest log in with Google or get a reset link)`)
  } finally {
    await src.end({ timeout: 5 })
    await dst.end({ timeout: 5 })
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
