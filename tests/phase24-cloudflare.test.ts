import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import bcrypt from 'bcryptjs'
import { NextRequest } from 'next/server'
import { db, closeDb } from '@/server/db'
import { nativeIdentityProvider } from '@/server/integrations/identity/native'
import { signStorageLink, verifyStorageLink } from '@/server/integrations/storage/signing'
import { r2StorageAdapter, setR2BucketForTest, type R2Like } from '@/server/integrations/storage/r2'
import { PUT as uploadRoute } from '@/app/api/storage/upload/route'
import { GET as objectRoute } from '@/app/api/storage/object/route'
import { resetDb } from './helpers'

const SECRET = 'x'.repeat(40)

function fakeBucket() {
  const objects = new Map<string, { data: Uint8Array; contentType: string }>()
  const bucket: R2Like = {
    async head(key) {
      const o = objects.get(key)
      return o ? { size: o.data.byteLength, httpMetadata: { contentType: o.contentType } } : null
    },
    async get(key) {
      const o = objects.get(key)
      if (!o) return null
      return { body: new Response(o.data as unknown as BodyInit).body!, size: o.data.byteLength, httpMetadata: { contentType: o.contentType } }
    },
    async put(key, value, opts) {
      objects.set(key, { data: new Uint8Array(value as Uint8Array), contentType: opts?.httpMetadata?.contentType ?? '' })
      return {}
    },
  }
  return { bucket, objects }
}

function idToken(claims: Record<string, unknown>) {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`
}

beforeEach(async () => {
  await resetDb()
  process.env.STORAGE_SIGNING_SECRET = SECRET
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-123.apps.googleusercontent.com'
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'shh'
})
afterEach(() => {
  vi.unstubAllGlobals()
  setR2BucketForTest(null)
})
afterAll(closeDb)

describe('Native identity provider (Supabase-free login)', () => {
  it('accepts a password hash imported from Supabase auth.users ($2a$ bcrypt)', async () => {
    const supabaseHash = (await bcrypt.hash('Rahasia#2026', 10)).replace(/^\$2b\$/, '$2a$')
    await db()`insert into local_identities (email, password_hash) values ('staf@drmetz.test', ${supabaseHash})`
    expect(await nativeIdentityProvider.verifyPassword('staf@drmetz.test', 'Rahasia#2026')).toBe(true)
    expect(await nativeIdentityProvider.verifyPassword('staf@drmetz.test', 'salah')).toBe(false)
    expect(await nativeIdentityProvider.verifyPassword('tidak-ada@drmetz.test', 'Rahasia#2026')).toBe(false)
  })

  it('setPassword stores a new hash that verifies', async () => {
    await nativeIdentityProvider.setPassword('baru@drmetz.test', 'PasswordBaru1!')
    expect(await nativeIdentityProvider.verifyPassword('baru@drmetz.test', 'PasswordBaru1!')).toBe(true)
  })

  it('builds a Google authorize URL with PKCE and state', () => {
    const url = new URL(nativeIdentityProvider.googleAuthorizeUrl({ state: 'st', redirectUri: 'https://app.test/api/auth/google/callback', codeChallenge: 'cc' }))
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.searchParams.get('client_id')).toBe('client-123.apps.googleusercontent.com')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('state')).toBe('st')
  })

  it('exchanges the code and returns the Google email; rejects a token for another client', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = new URLSearchParams(init.body as string)
      expect(body.get('code_verifier')).toBe('verifier')
      return Response.json({ id_token: idToken({ iss: 'https://accounts.google.com', aud: 'client-123.apps.googleusercontent.com', email: 'Owner@DrMetz.test', email_verified: true }) })
    })
    vi.stubGlobal('fetch', fetchMock)
    const params = new URLSearchParams({ code: 'abc', state: 'st' })
    await expect(nativeIdentityProvider.googleCallback({ params, redirectUri: 'https://app.test/cb', codeVerifier: 'verifier' }))
      .resolves.toEqual({ email: 'owner@drmetz.test', emailVerified: true })

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id_token: idToken({ iss: 'https://accounts.google.com', aud: 'other', email: 'x@y.z' }) })))
    await expect(nativeIdentityProvider.googleCallback({ params, redirectUri: 'https://app.test/cb', codeVerifier: 'verifier' })).rejects.toThrow()
  })
})

describe('R2 storage behind signed app links', () => {
  it('signed links verify only for the same operation, path and before expiry', () => {
    const q = signStorageLink('get', 'u/a/b/file.pdf', 60, 'Kontrak.pdf', 1_000_000)
    expect(verifyStorageLink('get', q, 1_000_000)).toEqual({ path: 'u/a/b/file.pdf', downloadName: 'Kontrak.pdf' })
    expect(verifyStorageLink('put', q, 1_000_000)).toBeNull()
    expect(verifyStorageLink('get', q, 1_000_000 + 61_000)).toBeNull()
    const tampered = new URLSearchParams(q)
    tampered.set('p', 'u/other/b/file.pdf')
    expect(verifyStorageLink('get', tampered, 1_000_000)).toBeNull()
  })

  it('upload → objectInfo → signed download round trip, no overwrite, type and size enforced', async () => {
    const { bucket } = fakeBucket()
    setR2BucketForTest(bucket)
    const path = 'u/00000000-0000-0000-0000-000000000001/11111111-1111-1111-1111-111111111111/izin.pdf'
    const { uploadUrl } = await r2StorageAdapter.createSignedUpload(path)
    expect(uploadUrl.startsWith('/api/storage/upload?')).toBe(true)

    const put = (url: string, type: string, body: BodyInit) =>
      uploadRoute(new NextRequest(new URL(url, 'http://localhost:3000'), { method: 'PUT', headers: { 'Content-Type': type }, body }))

    expect((await put(uploadUrl, 'text/html', 'x')).status).toBe(415)
    expect((await put(uploadUrl.replace(/s=[^&]+/, 's=bad'), 'application/pdf', 'x')).status).toBe(403)
    expect((await put(uploadUrl, 'application/pdf', '%PDF-1.4 test')).status).toBe(200)
    expect((await put(uploadUrl, 'application/pdf', '%PDF-1.4 again')).status).toBe(409)

    expect(await r2StorageAdapter.objectInfo(path)).toEqual({ size: 13, mimeType: 'application/pdf' })
    expect(await r2StorageAdapter.objectInfo('u/x/y/missing.pdf')).toBeNull()

    const dl = await r2StorageAdapter.createSignedDownload(path, { expiresIn: 60, downloadName: 'Izin Operasional.pdf' })
    expect(dl).toMatch(/^http:\/\/localhost:3000\/api\/storage\/object\?/)
    const res = await objectRoute(new NextRequest(dl!))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('content-disposition')).toContain('attachment')
    expect(await res.text()).toBe('%PDF-1.4 test')
    expect(await r2StorageAdapter.createSignedDownload('u/x/y/missing.pdf', { expiresIn: 60 })).toBeNull()
  })
})
