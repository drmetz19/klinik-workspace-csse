import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Flash messages travel in the redirect URL (?msg= / ?err=). Without a signature anyone could craft
 * a link such as /login?err=... that shows arbitrary text on our own pages (phishing). redirect303
 * adds ?fs=<hmac>; pages only render msg/err when that signature matches.
 */
function secret(): string {
  return (
    process.env.FLASH_SIGNING_SECRET ||
    process.env.STORAGE_SIGNING_SECRET ||
    process.env.CRON_SECRET ||
    'csse-dev-flash-secret'
  )
}

const payload = (msg?: string, err?: string) => `flash\n${msg ?? ''}\n${err ?? ''}`

export function signFlash(msg?: string, err?: string): string {
  return createHmac('sha256', secret()).update(payload(msg, err)).digest('base64url')
}

export function verifyFlash(msg: string | undefined, err: string | undefined, sig: string | undefined): boolean {
  if (!sig || (!msg && !err)) return false
  const a = Buffer.from(signFlash(msg, err))
  const b = Buffer.from(sig)
  return a.length === b.length && timingSafeEqual(a, b)
}
