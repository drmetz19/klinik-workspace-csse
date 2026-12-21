import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

/** Uptime check: the Worker answers. Touches no database and reveals nothing. */
export function GET() {
  return NextResponse.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } })
}
