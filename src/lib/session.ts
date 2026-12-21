import 'server-only'
import { cache } from 'react'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { getSessionUser } from '@/server/services/auth'
import { SESSION_COOKIE } from '@/server/http'
import type { IdentityContext } from '@/server/context'
import { verifyFlash } from '@/server/flash'

export const currentUser = cache(async (): Promise<IdentityContext | null> => {
  const store = await cookies()
  return getSessionUser(store.get(SESSION_COOKIE)?.value)
})

/** Untuk halaman: wajib login, kalau tidak → /login. */
export async function requireUser(): Promise<IdentityContext> {
  const ctx = await currentUser()
  if (!ctx) redirect('/login')
  if (ctx.mustChangePassword) redirect('/change-password')
  return ctx
}

export type SearchParams = Promise<Record<string, string | string[] | undefined>>

export async function sp(searchParams: SearchParams) {
  const raw = await searchParams
  const one = (k: string) => {
    const v = raw[k]
    return Array.isArray(v) ? v[0] : v
  }
  // msg/err are only trusted when redirect303 signed them (?fs=); otherwise a crafted link could show any text.
  const flashOk = verifyFlash(one('msg'), one('err'), one('fs'))
  const get = (k: string) => ((k === 'msg' || k === 'err') && !flashOk ? undefined : one(k))
  return { raw, get }
}
