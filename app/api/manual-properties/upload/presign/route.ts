import { NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireAgentDraftSession } from '@/lib/agentAuth'
import { createSignedPutUrl, createSignedPutUrlForKey } from '@/lib/s3'
import { buildAssetUrl } from '@/lib/assetUrl'
import { PROPERTY_FLOOR_PLAN_ALLOWED_TYPES, PROPERTY_MEDIA_ALLOWED_TYPES, PROPERTY_MEDIA_MAX_IMAGE_BYTES } from '@/lib/propertyMedia'
import { StorageError } from '@/lib/storage/storage.errors'

export const runtime = 'nodejs'

// Image and video limits remain infrastructure safeguards; brochures have no product cap.
const VIDEO_MAX_SIZE = Number(process.env.PROJECT_VIDEO_MAX_SIZE_BYTES) || 500 * 1024 * 1024 // 500MB default
const IMAGE_MAX_SIZE = Number(process.env.PROJECT_IMAGE_MAX_SIZE_BYTES) || PROPERTY_MEDIA_MAX_IMAGE_BYTES

const BodySchema = z.object({
  propertyId: z.string().trim().min(1),
  category: z.enum(['COVER', 'EXTERIOR', 'LIVING_ROOM', 'BEDROOM', 'KITCHEN', 'BATHROOM', 'VIEW', 'FLOOR_PLANS', 'AMENITIES', 'OTHER', 'BROCHURE', 'VIDEO']),
  filename: z.string().trim().min(1).max(160),
  contentType: z.string().trim().min(1).max(100),
  sizeBytes: z.number().int().min(1),
  uploadId: z.string().uuid().optional(),
  altText: z.string().trim().max(200).optional(),
  floorPlanTitle: z.string().trim().max(160).optional(),
  floorPlanBedroomCount: z.number().int().min(0).max(100).optional().nullable(),
})

function safeFilename(name: string) {
  return name
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 120)
}

function isAllowedImageType(mime: string) {
  return (PROPERTY_MEDIA_ALLOWED_TYPES as readonly string[]).includes(mime.toLowerCase())
}

function isAllowedPdf(mime: string) {
  return mime === 'application/pdf'
}

function isAllowedFloorPlanType(mime: string) {
  return (PROPERTY_FLOOR_PLAN_ALLOWED_TYPES as readonly string[]).includes(mime.toLowerCase())
}

function isAllowedVideoType(mime: string) {
  return mime === 'video/mp4' || mime === 'video/webm'
}

function folderForUpload(category: string, propertyId: string) {
  if (category === 'VIDEO') return `public/properties/${propertyId}/videos`
  if (category === 'BROCHURE') return `private/properties/${propertyId}/documents`
  return `public/properties/${propertyId}/images`
}

export async function POST(req: Request) {
  const requestId = req.headers.get('x-request-id')?.slice(0, 128) || crypto.randomUUID()
  let stage = 'authentication'
  let context: Record<string, unknown> = {}
  try {
    const auth = await requireAgentDraftSession()
    if (!auth.ok) {
      return NextResponse.json({ success: false, message: auth.message }, { status: auth.status })
    }

    stage = 'request_validation'
    const body = await req.json().catch(() => null)
    const parsed = BodySchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ success: false, message: 'Invalid data' }, { status: 400 })
    }

    const { propertyId, category, filename, contentType, sizeBytes, uploadId } = parsed.data
    context = {
      propertyId,
      agentId: auth.agentId,
      uploadId: uploadId || null,
      fileName: filename.slice(0, 160),
      fileSizeBytes: sizeBytes,
      contentType: contentType.slice(0, 100),
      category,
    }

    const property = await (prisma as any).manualProperty.findFirst({ where: { id: propertyId, agentId: auth.agentId } })
    if (!property) {
      return NextResponse.json({ success: false, message: 'Not found' }, { status: 404 })
    }

    if (property.status !== 'DRAFT' && property.status !== 'REJECTED') {
      return NextResponse.json({ success: false, message: 'Cannot upload after submission' }, { status: 400 })
    }

    const isBrochure = category === 'BROCHURE'
    const isVideo = category === 'VIDEO'

    if (isBrochure) {
      if (!isAllowedPdf(contentType)) {
        return NextResponse.json({ success: false, message: 'Only PDF brochures are allowed.' }, { status: 400 })
      }
    } else if (isVideo) {
      if (!isAllowedVideoType(contentType)) {
        return NextResponse.json({ success: false, message: 'Only MP4/WebM videos are allowed.' }, { status: 400 })
      }
      const maxMB = Math.floor(VIDEO_MAX_SIZE / 1024 / 1024)
      if (sizeBytes > VIDEO_MAX_SIZE) {
        return NextResponse.json({ success: false, message: `Video too large (max ${maxMB}MB).` }, { status: 400 })
      }
    } else if (category === 'FLOOR_PLANS') {
      if (!isAllowedFloorPlanType(contentType)) {
        return NextResponse.json({ success: false, message: 'Floor plans must be JPG, PNG, WebP, SVG, or PDF files.' }, { status: 400 })
      }
      if (sizeBytes > IMAGE_MAX_SIZE) {
        const maxMB = Math.floor(IMAGE_MAX_SIZE / 1024 / 1024)
        return NextResponse.json({ success: false, message: `Floor plan too large (max ${maxMB}MB).` }, { status: 400 })
      }
    } else {
      if (!isAllowedImageType(contentType)) {
        return NextResponse.json({ success: false, message: 'Only JPG/PNG/WebP images are allowed.' }, { status: 400 })
      }
      if (sizeBytes > IMAGE_MAX_SIZE) {
        const maxMB = Math.floor(IMAGE_MAX_SIZE / 1024 / 1024)
        return NextResponse.json({ success: false, message: `Image too large (max ${maxMB}MB).` }, { status: 400 })
      }
    }

    const safeName = safeFilename(filename) || 'upload'

    stage = 'signed_url_generation'
    const folder = folderForUpload(category, propertyId)
    const signed = uploadId
      ? await createSignedPutUrlForKey({
          key: `${folder}/${uploadId}-${safeName}`,
          contentType,
          expiresInSeconds: 600,
        })
      : await createSignedPutUrl({
          folder,
          filename: safeName,
          contentType,
          expiresInSeconds: 600,
        })

    return NextResponse.json({
      success: true,
      uploadUrl: signed.uploadUrl,
      objectUrl: buildAssetUrl(signed.key) || signed.key,
      key: signed.key,
      bucket: signed.bucket,
      region: signed.region,
      expiresIn: signed.expiresIn,
      category,
      contentType,
      uploadId,
    })
  } catch (error) {
    console.error(JSON.stringify({
      event: 'manual_property_media_presign_failed',
      requestId,
      ...context,
      storageProvider: 'gcs',
      stage,
      errorCode: error instanceof StorageError ? error.code : 'UNKNOWN',
      error: error instanceof Error ? error.message.replace(/https?:\/\/\S+/gi, '[redacted-url]').slice(0, 240) : 'Unknown error',
    }))
    return NextResponse.json({
      success: false,
      code: stage === 'signed_url_generation' ? 'STORAGE_PRESIGN_FAILED' : 'UPLOAD_PREPARATION_FAILED',
      message: stage === 'signed_url_generation'
        ? 'The upload service could not prepare this file. Please retry shortly.'
        : 'Failed to prepare upload.',
    }, { status: stage === 'signed_url_generation' ? 503 : 500 })
  }
}
