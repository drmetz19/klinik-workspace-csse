/**
 * Uploads the backup made by `pnpm storage:backup` into the R2 bucket bound as CSSE_DOCUMENTS,
 * keeping the same object paths, and checks each file's md5 against storage-manifest.csv first.
 *
 *   OUT_DIR="C:\project ai\backup\workspacedrmetz-YYYY-MM-DD" R2_BUCKET=workspacedrmetz-documents pnpm storage:to-r2
 * Needs `wrangler login` on the machine. Prints counts and paths' ordinal numbers only.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { EXTENSION_TYPES } from '../src/lib/upload-types'

function parseCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted) {
      if (c === '\\' && line[i + 1]) cur += line[++i]
      else if (c === '"') quoted = false
      else cur += c
    } else if (c === '"') quoted = true
    else if (c === ',') (out.push(cur), (cur = ''))
    else cur += c
  }
  out.push(cur)
  return out
}

const out = process.env.OUT_DIR
const bucket = process.env.R2_BUCKET ?? 'workspacedrmetz-documents'
if (!out) throw new Error('OUT_DIR must be set')
// With a storage-manifest.csv (pnpm storage:backup) md5s are checked; otherwise (older JSON backup)
// every file under storage/csse-documents is uploaded with its type taken from the extension.
function walk(dir: string, base = ''): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name), `${base}${e.name}/`) : [`${base}${e.name}`],
  )
}
const manifest = path.join(out, 'storage-manifest.csv')
const rows: string[][] = fs.existsSync(manifest)
  ? fs.readFileSync(manifest, 'utf8').trim().split('\n').slice(1).filter(Boolean).map(parseCsvLine)
  : walk(path.join(out, 'storage', 'csse-documents')).map((p) => {
      const data = fs.readFileSync(path.join(out, 'storage', 'csse-documents', ...p.split('/')))
      const ext = p.split('.').pop()?.toLowerCase() ?? ''
      return ['csse-documents', p, String(data.length), EXTENSION_TYPES[ext] ?? 'application/octet-stream', createHash('md5').update(data).digest('hex')]
    })
let ok = 0
rows.forEach(([srcBucket, objectPath, , type, md5], i) => {
  const file = path.join(out, 'storage', srcBucket, ...objectPath.split('/'))
  const data = fs.readFileSync(file)
  if (createHash('md5').update(data).digest('hex') !== md5) throw new Error(`md5 mismatch for manifest row ${i + 1}`)
  // Windows needs a shell for npx.cmd; quote every argument there because paths contain spaces.
  const win = process.platform === 'win32'
  const q = (a: string) => (win ? `"${a.replace(/"/g, '\\"')}"` : a)
  const args = ['wrangler', 'r2', 'object', 'put', `${bucket}/${objectPath}`, '--file', file, '--content-type', type, '--remote'].map(q)
  const r = spawnSync('npx', args, { stdio: ['ignore', 'ignore', 'inherit'], shell: win })
  if (r.status !== 0) throw new Error(`upload failed for manifest row ${i + 1}`)
  ok++
})
console.log(`manifest rows: ${rows.length}, uploaded with matching md5: ${ok}`)
