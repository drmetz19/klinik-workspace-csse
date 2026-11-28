import { getCloudflareContext } from '@opennextjs/cloudflare'
import { config } from '../../config'
import { ServiceError } from '../../errors'
import { signStorageLink } from './signing'
import type { StorageAdapter } from './index'

/** Minimal shape of the R2 binding we use (avoids depending on @cloudflare/workers-types). */
export interface R2Like {
  head(key: string): Promise<{ size: number; httpMetadata?: { contentType?: string } } | null>
  get(key: string): Promise<{ body: ReadableStream; size: number; httpMetadata?: { contentType?: string } } | null>
  put(key: string, value: ReadableStream | ArrayBuffer | Uint8Array, opts?: { httpMetadata?: { contentType?: string }; onlyIf?: { etagDoesNotMatch?: string } }): Promise<unknown | null>
}

let bucketOverride: R2Like | null = null
export function setR2BucketForTest(b: R2Like | null) {
  bucketOverride = b
}

/** The `CSSE_DOCUMENTS` R2 binding (wrangler.jsonc). Object keys are the same paths used in Supabase Storage. */
export function documentsBucket(): R2Like {
  if (bucketOverride) return bucketOverride
  let bucket: R2Like | undefined
  try {
    bucket = (getCloudflareContext().env as unknown as Record<string, R2Like | undefined>).CSSE_DOCUMENTS
  } catch {
    bucket = undefined
  }
  if (!bucket) throw new ServiceError('UNAVAILABLE', 'Penyimpanan berkas belum dikonfigurasi (binding R2 CSSE_DOCUMENTS).')
  return bucket
}

const UPLOAD_LINK_SECONDS = 2 * 60 * 60

export const r2StorageAdapter: StorageAdapter = {
  async createSignedUpload(path) {
    // Relative: the browser PUTs to this same app (same origin, so no CORS on the bucket).
    return { uploadUrl: `/api/storage/upload?${signStorageLink('put', path, UPLOAD_LINK_SECONDS)}` }
  },

  async objectInfo(path) {
    let head
    try {
      head = await documentsBucket().head(path)
    } catch (e) {
      if (e instanceof ServiceError) throw e
      throw new ServiceError('UNAVAILABLE', 'Penyimpanan berkas sedang tidak dapat dijangkau.')
    }
    if (!head) return null
    return { size: head.size, mimeType: (head.httpMetadata?.contentType ?? 'application/octet-stream').split(';')[0].trim() }
  },

  async createSignedDownload(path, opts) {
    if (!(await r2StorageAdapter.objectInfo(path))) return null
    const q = signStorageLink('get', path, opts.expiresIn, opts.downloadName ?? '')
    return new URL(`/api/storage/object?${q}`, config.appUrl).toString()
  },
}
