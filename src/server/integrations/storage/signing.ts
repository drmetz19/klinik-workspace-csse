import { createHmac, timingSafeEqual } from 'node:crypto'
import { config } from '../../config'
import { ServiceError } from '../../errors'

/**
 * Short-lived links for the R2 adapter. R2 is reached through a Worker binding, so the browser
 * never talks to R2: it gets an app URL whose query carries an HMAC over (operation, path, expiry, name).
 * Links are only issued after the permission engine has approved the request.
 */
export type StorageOp = 'put' | 'get'

function secret(): string {
  const s = config.storage.signingSecret
  if (s.length < 32) throw new ServiceError('UNAVAILABLE', 'Penyimpanan berkas belum dikonfigurasi (STORAGE_SIGNING_SECRET).')
  return s
}

function mac(op: StorageOp, path: string, exp: number, name: string): string {
  return createHmac('sha256', secret()).update(`${op}\n${path}\n${exp}\n${name}`).digest('base64url')
}

export function signStorageLink(op: StorageOp, path: string, expiresInSeconds: number, downloadName = '', now = Date.now()): URLSearchParams {
  const exp = Math.floor(now / 1000) + Math.max(1, Math.floor(expiresInSeconds))
  const q = new URLSearchParams({ p: path, e: String(exp), s: mac(op, path, exp, downloadName) })
  if (downloadName) q.set('dl', downloadName)
  return q
}

/** Returns the verified path and download name, or null when the link is forged, altered or expired. */
export function verifyStorageLink(op: StorageOp, q: URLSearchParams, now = Date.now()): { path: string; downloadName: string } | null {
  const path = q.get('p') ?? ''
  const exp = Number(q.get('e'))
  const sig = q.get('s') ?? ''
  const name = q.get('dl') ?? ''
  if (!path || !Number.isInteger(exp) || !sig) return null
  if (exp < Math.floor(now / 1000)) return null
  const expected = Buffer.from(mac(op, path, exp, name))
  const given = Buffer.from(sig)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  return { path, downloadName: name }
}
