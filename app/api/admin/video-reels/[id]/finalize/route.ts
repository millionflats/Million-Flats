import { NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/adminAuth'
import { finalizeAdminReel, VideoMediaError } from '@/lib/videoReels/adminFinalize'

export const runtime = 'nodejs'

export async function POST(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdminSession()
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status, headers: { 'Cache-Control': 'no-store' } })
  }

  try {
    const result = await finalizeAdminReel(auth.userId, params.id)
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status, headers: { 'Cache-Control': 'no-store' } })
    }
    return NextResponse.json({ success: true, status: result.status, durationMs: result.durationMs }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof VideoMediaError) {
      const status = error.code === 'INVALID_MEDIA' ? 400 : 503
      if (error.code !== 'INVALID_MEDIA') console.error('Admin video reel media verification is unavailable', error.code)
      return NextResponse.json({ error: error.message }, { status, headers: { 'Cache-Control': 'no-store' } })
    }
    console.error('Admin video reel media verification failed', error)
    return NextResponse.json({ error: 'Unable to verify uploaded media' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
}
