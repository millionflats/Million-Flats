import { prisma } from '@/lib/prisma'
import { writeVideoAudit } from '@/lib/videoReels/audit'
import { inspectVideoObject, VideoMediaError } from '@/lib/videoReels/media'

export type AdminReelFinalizeOutcome =
  | { ok: true; status: 'PENDING_REVIEW'; durationMs: number }
  | { ok: false; status: number; error: string }

function isVideoMimeType(value: string): value is 'video/mp4' | 'video/webm' {
  return value === 'video/mp4' || value === 'video/webm'
}

export async function finalizeAdminReel(
  adminUserId: string,
  reelId: string,
): Promise<AdminReelFinalizeOutcome> {
  const reel = await prisma.videoReel.findUnique({
    where: { id: reelId },
    select: {
      id: true,
      ownerUserId: true,
      mediaObjectKey: true,
      mediaMimeType: true,
      mediaSizeBytes: true,
      mediaVerifiedAt: true,
      mediaDeletedAt: true,
      moderationStatus: true,
      durationMs: true,
    },
  })
  if (!reel || reel.ownerUserId !== adminUserId) {
    return { ok: false, status: 404, error: 'Video reel not found' }
  }
  if (reel.mediaDeletedAt) {
    return { ok: false, status: 410, error: 'The uploaded video has expired and cannot be finalized' }
  }
  if (reel.moderationStatus === 'PENDING_REVIEW' && reel.mediaVerifiedAt) {
    return { ok: true, status: 'PENDING_REVIEW', durationMs: reel.durationMs }
  }
  if (reel.moderationStatus !== 'DRAFT' || reel.mediaVerifiedAt) {
    return { ok: false, status: 409, error: 'This video reel cannot be finalized' }
  }
  if (!reel.mediaObjectKey.startsWith(`private/video-reels/${adminUserId}/`)) {
    return { ok: false, status: 403, error: 'Upload ownership could not be verified' }
  }
  if (!isVideoMimeType(reel.mediaMimeType)) {
    return { ok: false, status: 400, error: 'Unsupported video format' }
  }

  const inspected = await inspectVideoObject({
    key: reel.mediaObjectKey,
    expectedContentType: reel.mediaMimeType,
    expectedSizeBytes: reel.mediaSizeBytes,
  })
  const mediaVerifiedAt = new Date()
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.videoReel.updateMany({
      where: {
        id: reel.id,
        ownerUserId: adminUserId,
        moderationStatus: 'DRAFT',
        mediaVerifiedAt: null,
        mediaDeletedAt: null,
      },
      data: {
        durationMs: inspected.durationMs,
        mediaVerifiedAt,
        moderationStatus: 'PENDING_REVIEW',
      },
    })

    if (updated.count === 1) {
      await writeVideoAudit(tx, {
        actorUserId: adminUserId,
        entityType: 'REEL',
        entityId: reel.id,
        action: 'REEL_ADMIN_UPLOAD_SUBMITTED',
        beforeState: { moderationStatus: 'DRAFT' },
        afterState: {
          moderationStatus: 'PENDING_REVIEW',
          mediaMimeType: reel.mediaMimeType,
          mediaSizeBytes: reel.mediaSizeBytes,
          durationMs: inspected.durationMs,
          mediaVerifiedAt: mediaVerifiedAt.toISOString(),
        },
      })
      return { status: 'PENDING_REVIEW' as const, durationMs: inspected.durationMs }
    }

    const current = await tx.videoReel.findUnique({
      where: { id: reel.id },
      select: {
        ownerUserId: true,
        moderationStatus: true,
        mediaVerifiedAt: true,
        mediaDeletedAt: true,
        durationMs: true,
      },
    })
    if (current?.ownerUserId === adminUserId
      && current.moderationStatus === 'PENDING_REVIEW'
      && current.mediaVerifiedAt
      && !current.mediaDeletedAt) {
      return { status: 'PENDING_REVIEW' as const, durationMs: current.durationMs }
    }
    return null
  })

  if (!result) {
    return { ok: false, status: 409, error: 'This video reel cannot be finalized' }
  }
  return { ok: true, ...result }
}

export { VideoMediaError }
