import crypto from 'node:crypto'
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminSession } from '@/lib/adminAuth'
import { uploadToS3Key } from '@/lib/s3'
import { consumeVideoRateLimit } from '@/lib/videoReels/rateLimit'
import { parseBoundedPositiveInt } from '@/lib/videoReels/config'
import { finalizeAdminReel, VideoMediaError } from '@/lib/videoReels/adminFinalize'

export const runtime = 'nodejs'

const DEFAULT_MAX_SIZE_BYTES = 100 * 1024 * 1024
const MAX_SIZE_BYTES = 500 * 1024 * 1024
const EXTENSIONS = { 'video/mp4': 'mp4', 'video/webm': 'webm' } as const

type VideoMimeType = keyof typeof EXTENSIONS

function isUniqueConstraintError(error: unknown) {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === 'P2002'
}

function isMatchingDraft(
  reel: {
    ownerUserId: string
    title: string
    caption: string | null
    mediaMimeType: string
    mediaSizeBytes: number
    moderationStatus: string
    mediaVerifiedAt: Date | null
    mediaDeletedAt: Date | null
  },
  ownerUserId: string,
  body: {
    uploadId: string
    title: string
    caption?: string
    contentType: VideoMimeType
    sizeBytes: number
  },
) {
  return reel.ownerUserId === ownerUserId
    && reel.title === body.title
    && reel.caption === (body.caption || null)
    && reel.mediaMimeType === body.contentType
    && reel.mediaSizeBytes === body.sizeBytes
    && reel.moderationStatus === 'DRAFT'
    && reel.mediaVerifiedAt === null
    && reel.mediaDeletedAt === null
}

export async function POST(request: Request) {
  const auth = await requireAdminSession()
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status, headers: { 'Cache-Control': 'no-store' } })
  }

  const form = await request.formData().catch(() => null)
  const uploadId = String(form?.get('uploadId') || '')
  const title = String(form?.get('title') || '').trim()
  const caption = String(form?.get('caption') || '').trim()
  const file = form?.get('file')

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)
    || title.length < 1
    || title.length > 120
    || caption.length > 2000
    || !file
    || !(file instanceof File)) {
    return NextResponse.json({ error: 'Invalid upload details' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }

  const rawContentType = String(file.type || '').trim().toLowerCase()
  if (rawContentType !== 'video/mp4' && rawContentType !== 'video/webm') {
    return NextResponse.json({ error: 'Choose a valid MP4 or WebM video file.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }
  const contentType: VideoMimeType = rawContentType
  const maxSizeBytes = parseBoundedPositiveInt(
    process.env.VIDEO_REEL_MAX_SIZE_BYTES,
    DEFAULT_MAX_SIZE_BYTES,
    MAX_SIZE_BYTES,
  )
  if (!file.size || file.size > maxSizeBytes) {
    return NextResponse.json({
      error: `Video exceeds the ${Math.floor(maxSizeBytes / 1024 / 1024)} MiB limit`,
    }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }

  try {
    try {
      const rate = await consumeVideoRateLimit(`admin-upload:${auth.userId}`, 10, 60 * 60)
      if (!rate.allowed) {
        return NextResponse.json({ error: 'Upload limit reached. Try again later.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } })
      }
    } catch (error) {
      console.error('Admin video reel rate limit unavailable; continuing upload', error)
    }

    const body = {
      uploadId,
      title,
      caption: caption || undefined,
      contentType,
      sizeBytes: file.size,
    }
    let reel = await prisma.videoReel.findUnique({
      where: { id: uploadId },
      select: {
        id: true,
        ownerUserId: true,
        title: true,
        caption: true,
        mediaObjectKey: true,
        mediaMimeType: true,
        mediaSizeBytes: true,
        mediaVerifiedAt: true,
        mediaDeletedAt: true,
        moderationStatus: true,
      },
    })
    let createdDraft = false

    if (!reel) {
      const key = `private/video-reels/${auth.userId}/${uploadId}/${crypto.randomUUID()}.${EXTENSIONS[contentType]}`
      try {
        reel = await prisma.videoReel.create({
          data: {
            id: uploadId,
            ownerUserId: auth.userId,
            title,
            caption: caption || null,
            mediaObjectKey: key,
            mediaMimeType: contentType,
            mediaSizeBytes: file.size,
            durationMs: 1,
          },
          select: {
            id: true,
            ownerUserId: true,
            title: true,
            caption: true,
            mediaObjectKey: true,
            mediaMimeType: true,
            mediaSizeBytes: true,
            mediaVerifiedAt: true,
            mediaDeletedAt: true,
            moderationStatus: true,
          },
        })
        createdDraft = true
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error
        reel = await prisma.videoReel.findUnique({
          where: { id: uploadId },
          select: {
            id: true,
            ownerUserId: true,
            title: true,
            caption: true,
            mediaObjectKey: true,
            mediaMimeType: true,
            mediaSizeBytes: true,
            mediaVerifiedAt: true,
            mediaDeletedAt: true,
            moderationStatus: true,
          },
        })
        if (!reel) throw error
      }
    }

    if (!isMatchingDraft(reel, auth.userId, body)) {
      return NextResponse.json({ error: 'Upload ID conflicts with an existing reel' }, { status: 409, headers: { 'Cache-Control': 'no-store' } })
    }

    try {
      await uploadToS3Key({
        buffer: Buffer.from(await file.arrayBuffer()),
        key: reel.mediaObjectKey,
        contentType,
      })
    } catch (error) {
      if (createdDraft) {
        await prisma.videoReel.deleteMany({
          where: {
            id: reel.id,
            ownerUserId: auth.userId,
            moderationStatus: 'DRAFT',
            mediaVerifiedAt: null,
          },
        }).catch((cleanupError) => {
          console.error('Admin video reel server draft cleanup failed', cleanupError)
        })
      }
      console.error('Admin video reel server upload failed', error)
      return NextResponse.json({ error: 'Unable to upload the video' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    }

    try {
      const result = await finalizeAdminReel(auth.userId, reel.id)
      if (!result.ok) {
        return NextResponse.json({
          error: result.error,
          reelId: reel.id,
        }, { status: result.status, headers: { 'Cache-Control': 'no-store' } })
      }
      return NextResponse.json({
        success: true,
        reelId: reel.id,
        status: result.status,
        durationMs: result.durationMs,
      }, { headers: { 'Cache-Control': 'no-store' } })
    } catch (error) {
      if (error instanceof VideoMediaError) {
        const status = error.code === 'INVALID_MEDIA' ? 400 : 503
        return NextResponse.json({
          error: error.message,
          reelId: reel.id,
        }, { status, headers: { 'Cache-Control': 'no-store' } })
      }
      console.error('Admin video reel server finalization failed', error)
      return NextResponse.json({
        error: 'Unable to verify uploaded media',
        reelId: reel.id,
      }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    }
  } catch (error) {
    console.error('Admin video reel server upload preparation failed', error)
    return NextResponse.json({ error: 'Unable to prepare the video upload' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
}
