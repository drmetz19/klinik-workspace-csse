/**
 * Downloads every object of the private Supabase Storage bucket `csse-documents` into
 * <OUT_DIR>/storage/csse-documents/<path> and writes <OUT_DIR>/storage-manifest.csv
 * (bucket,path,size,content_type,md5). Runs on the owner's laptop; file contents never pass through chat.
 *
 *   ENV_FILE=<file with SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL> OUT_DIR="C:\project ai\backup\workspacedrmetz-YYYY-MM-DD" pnpm storage:backup
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import postgres from 'postgres'
import { loadEnv } from './env'

loadEnv(process.env.ENV_FILE ?? '.env.local')
const BUCKET = 'csse-documents'

async function main() {
  const url = (process.env.SUPABASE_URL ?? '').replace(/\/$/, '')
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  const dbUrl = process.env.SUPABASE_DB_URL
  const out = process.env.OUT_DIR
  if (!url || !key || !dbUrl || !out) throw new Error('SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL and OUT_DIR must be set')
  const sql = postgres(dbUrl, { max: 1, onnotice: () => {}, prepare: !/:6543\//.test(dbUrl) })
  const objects = await sql<{ name: string; size: string | null; mimetype: string | null }[]>`
    select name, metadata->>'size' as size, metadata->>'mimetype' as mimetype
    from storage.objects where bucket_id = ${BUCKET} order by name`
  await sql.end({ timeout: 5 })

  const lines = ['bucket,path,size,content_type,md5']
  let failed = 0
  for (const o of objects) {
    const res = await fetch(`${url}/storage/v1/object/${BUCKET}/${o.name.split('/').map(encodeURIComponent).join('/')}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    })
    if (!res.ok) {
      failed++
      console.error(`download failed (${res.status}) for object #${lines.length}`)
      continue
    }
    const data = Buffer.from(await res.arrayBuffer())
    const file = path.join(out, 'storage', BUCKET, ...o.name.split('/'))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, data)
    const md5 = createHash('md5').update(data).digest('hex')
    const type = o.mimetype ?? res.headers.get('content-type') ?? 'application/octet-stream'
    lines.push([BUCKET, JSON.stringify(o.name), data.length, type, md5].join(','))
  }
  fs.writeFileSync(path.join(out, 'storage-manifest.csv'), lines.join('\n') + '\n')
  console.log(`objects in bucket: ${objects.length}, downloaded: ${lines.length - 1}, failed: ${failed}`)
  if (failed) process.exit(1)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
