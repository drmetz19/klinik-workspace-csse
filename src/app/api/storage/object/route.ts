import { NextResponse, type NextRequest } from 'next/server'
import { verifyStorageLink } from '@/server/integrations/storage/signing'
import { documentsBucket } from '@/server/integrations/storage/r2'

function contentDisposition(kind: 'inline' | 'attachment', name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

/**
 * GET /api/storage/object?p=&e=&s=[&dl=] — serves one R2 object behind a short-lived signed link.
 * Links are issued by /api/files/{documentId} only after the permission check and audit entry.
 */
export async function GET(req: NextRequest) {
  const link = verifyStorageLink('get', req.nextUrl.searchParams)
  if (!link) return new NextResponse('Tautan berkas tidak valid atau kedaluwarsa.', { status: 403, headers: { 'Cache-Control': 'no-store' } })
  const obj = await documentsBucket().get(link.path)
  if (!obj) return new NextResponse('Berkas tidak ditemukan.', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  const name = link.downloadName || link.path.split('/').pop() || 'berkas'
  return new NextResponse(obj.body, {
    status: 200,
    headers: {
      'Content-Type': obj.httpMetadata?.contentType ?? 'application/octet-stream',
      'Content-Length': String(obj.size),
      'Content-Disposition': contentDisposition(link.downloadName ? 'attachment' : 'inline', name),
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'SAMEORIGIN',
    },
  })
}
