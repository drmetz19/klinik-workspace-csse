import postgres from 'postgres'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { config } from '../config'

export type Sql = postgres.Sql
export type Tx = postgres.TransactionSql

const globalForDb = globalThis as unknown as { __csseSql?: Sql; __csseSqlUrl?: string }

// Cloudflare Workers tie every socket to the request that opened it: a connection kept in a
// module-level pool is closed when that request ends, and the next request that reuses it fails
// with "This socket has been closed". On Workers each request therefore gets its own client,
// keyed by the request's ExecutionContext. Elsewhere (Node dev, tests, scripts) one pool is shared.
const onWorkers = typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers'
const perRequest = new WeakMap<object, Sql>()

function createClient(url: string, max: number): Sql {
  // Supabase pooler mode "transaction" (port 6543) tidak mendukung prepared statements.
  const pooled = /:6543\//.test(url) || process.env.DATABASE_POOLER === '1'
  return postgres(url, {
    max,
    prepare: !pooled,
    onnotice: () => {},
    // Keep fetch_types on everywhere, Workers included: without it postgres.js cannot parse or
    // serialize arrays (text[] comes back as "{a,b}", uuid[] params fail with "malformed array
    // literal"). It costs one small catalog query per client.
    fetch_types: true,
    types: {
      bigint: postgres.BigInt,
      // kolom `date` dikembalikan apa adanya (YYYY-MM-DD) agar tidak bergeser zona waktu
      date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x },
    },
  })
}

type CfContext = { env: Record<string, unknown>; ctx: object }

function workersContext(): CfContext | null {
  try {
    return getCloudflareContext() as unknown as CfContext
  } catch {
    return null
  }
}

/** Pool koneksi: satu per proses di Node, satu per request di Cloudflare Workers (lewat Hyperdrive bila ada). */
export function db(): Sql {
  if (onWorkers) {
    const cf = workersContext()
    const hyperdrive = cf?.env.HYPERDRIVE as { connectionString?: string } | undefined
    const url = hyperdrive?.connectionString ?? config.databaseUrl
    if (!cf?.ctx) return createClient(url, 1)
    let sql = perRequest.get(cf.ctx)
    if (!sql) {
      sql = createClient(url, 5)
      perRequest.set(cf.ctx, sql)
    }
    return sql
  }
  const url = config.databaseUrl
  if (!globalForDb.__csseSql || globalForDb.__csseSqlUrl !== url) {
    globalForDb.__csseSql = createClient(url, 10)
    globalForDb.__csseSqlUrl = url
  }
  return globalForDb.__csseSql
}

export async function closeDb() {
  if (globalForDb.__csseSql) {
    await globalForDb.__csseSql.end({ timeout: 5 })
    globalForDb.__csseSql = undefined
  }
}

/**
 * Menjalankan query atas nama user dengan role `csse_app_user` sehingga Row Level Security berlaku.
 * Lapisan pertahanan kedua — keputusan utama tetap di permission engine service layer.
 */
export async function withUserScope<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db().begin(async (tx) => {
    await tx`select set_config('csse.user_id', ${userId}, true)`
    await tx.unsafe('set local role csse_app_user')
    return fn(tx)
  }) as Promise<T>
}
