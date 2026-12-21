import { config } from '../../config'
import { localIdentityProvider } from './local'
import { supabaseIdentityProvider } from './supabase'
import { nativeIdentityProvider } from './native'
import type { IdentityProvider } from './types'

let override: IdentityProvider | null = null

export function identityProvider(): IdentityProvider {
  if (override) return override
  switch (config.identityProvider) {
    case 'native': return nativeIdentityProvider
    case 'supabase': return supabaseIdentityProvider
    default: return localIdentityProvider
  }
}

/** Untuk test: ganti provider. */
export function setIdentityProviderForTest(p: IdentityProvider | null) {
  override = p
}

export type { IdentityProvider } from './types'
