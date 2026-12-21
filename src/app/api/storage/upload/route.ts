import { NextResponse, type NextRequest } from 'next/server'
import { verifyStorageLink } from '@/server/integrations/storage/signing'
import { documentsBucket } from '@/server/integrations/storage/r2'
import { ALLOWED_UPLOAD_TYPES, MAX_UPLOAD_BYTES } from '@/lib/upload-types'

const text = (status: number, message: string) => new NextResponse(message, { status, headers: { 'Cache-Control': 'no-store' } })

/**
 * PUT /api/storage/upload?p=&e=&s= — browser upload of one document file into R2.
 * The link comes from /api/uploads/sign (after login + validation); this route only checks the HMAC,
 * type and size, and never overwrites an existing object.
 */
export async function PUT(req: NextRequest) {
  const link = verifyStorageLink('put', req.nextUrl.searchParams)
  if (!link) return text(403, 'Tautan unggah tidak valid atau kedaluwarsa.')
  const contentType = (req.headers.get('content-type') ?? '').split(';')[0].trim()
  if (!ALLOWED_UPLOAD_TYPES[contentType]) return text(415, 'Jenis berkas tidak didukung.')
  const declared = Number(req.headers.get('content-length') ?? NaN)
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) return text(413, 'Berkas terlalu besar.')
  if (!req.body) return text(400, 'Berkas kosong.')

  const body = new Uint8Array(await req.arrayBuffer())
  if (body.byteLength === 0) return text(400, 'Berkas kosong.')
  if (body.byteLength > MAX_UPLOAD_BYTES) return text(413, 'Berkas terlalu besar.')

  const bucket = documentsBucket()
  if (await bucket.head(link.path)) return text(409, 'Berkas sudah ada.')
  await bucket.put(link.path, body, { httpMetadata: { contentType } })
  return text(200, 'OK')
}
