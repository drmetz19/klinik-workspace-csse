import bcrypt from 'bcryptjs'
import { db } from '../../db'
import { config } from '../../config'
import { ServiceError } from '../../errors'
import type { IdentityProvider } from './types'

/**
 * Production identity provider without Supabase.
 * Passwords: bcrypt hashes in `local_identities` (Supabase's `auth.users.encrypted_password` hashes are
 * bcrypt too, so imported users keep their password — see scripts/import-supabase-identities.ts).
 * Google: OAuth 2.0 authorization code + PKCE straight against Google; the email comes from the
 * ID token returned by Google's token endpoint over TLS (server-to-server, so its signature need not be re-checked).
 */
const GOOGLE_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token'

function googleClient() {
  const { clientId, clientSecret } = config.googleOAuth
  if (!clientId || !clientSecret) throw new ServiceError('UNAVAILABLE', 'Login Google belum dikonfigurasi.')
  return { clientId, clientSecret }
}

/** Decodes the payload of a JWT without verifying it (only for tokens received directly from Google). */
export function decodeJwtPayload(token: string): Record<string, unknown> {
  const part = token.split('.')[1]
  if (!part) throw new ServiceError('INVALID_TOKEN', 'Login Google gagal diverifikasi.')
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>
  } catch {
    throw new ServiceError('INVALID_TOKEN', 'Login Google gagal diverifikasi.')
  }
}

export const nativeIdentityProvider: IdentityProvider = {
  name: 'native',

  async verifyPassword(email, password) {
    const [row] = await db()<{ password_hash: string }[]>`select password_hash from local_identities where email = ${email}`
    if (!row?.password_hash) return false
    // Supabase/GoTrue writes $2a$ hashes; bcryptjs verifies $2a$/$2b$/$2y$.
    return bcrypt.compare(password, row.password_hash)
  },

  async setPassword(email, password) {
    const hash = await bcrypt.hash(password, 10)
    await db()`
      insert into local_identities (email, password_hash) values (${email}, ${hash})
      on conflict (email) do update set password_hash = excluded.password_hash, updated_at = now()`
  },

  googleAuthorizeUrl({ state, redirectUri, codeChallenge }) {
    const { clientId } = googleClient()
    const u = new URL(GOOGLE_AUTHORIZE)
    u.searchParams.set('client_id', clientId)
    u.searchParams.set('redirect_uri', redirectUri)
    u.searchParams.set('response_type', 'code')
    u.searchParams.set('scope', 'openid email profile')
    u.searchParams.set('state', state)
    u.searchParams.set('code_challenge', codeChallenge)
    u.searchParams.set('code_challenge_method', 'S256')
    u.searchParams.set('prompt', 'select_account')
    return u.toString()
  },

  async googleCallback({ params, redirectUri, codeVerifier }) {
    const code = params.get('code')
    if (!code) throw new ServiceError('INVALID_TOKEN', 'Login Google dibatalkan atau gagal.')
    const { clientId, clientSecret } = googleClient()
    let res: Response
    try {
      res = await fetch(GOOGLE_TOKEN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: codeVerifier,
        }),
      })
    } catch {
      throw new ServiceError('UNAVAILABLE', 'Layanan login Google sedang tidak dapat dijangkau.')
    }
    if (!res.ok) throw new ServiceError('INVALID_TOKEN', 'Login Google gagal diverifikasi.')
    const body = (await res.json()) as { id_token?: string }
    if (!body.id_token) throw new ServiceError('INVALID_TOKEN', 'Login Google gagal diverifikasi.')
    const claims = decodeJwtPayload(body.id_token)
    const issOk = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com'
    if (!issOk || claims.aud !== clientId) throw new ServiceError('INVALID_TOKEN', 'Login Google gagal diverifikasi.')
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : ''
    if (!email) throw new ServiceError('INVALID_TOKEN', 'Akun Google tidak mengembalikan email.')
    return { email, emailVerified: claims.email_verified === true || claims.email_verified === 'true' }
  },
}
