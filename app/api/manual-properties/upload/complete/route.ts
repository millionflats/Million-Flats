import { NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireAgentDraftSession } from '@/lib/agentAuth'
import { getStorageProvider } from '@/lib/storage'
import { StorageError } from '@/lib/storage/storage.errors'
import { PROPERTY_MEDIA_MAX_IMAGE_BYTES } from '@/lib/propertyMedia'
import { buildAssetUrl } from '@/lib/assetUrl'

export const runtime = 'nodejs'

const BodySchema = z.object({
  propertyId: z.string().trim().min(1),
  category: z.enum(['COVER', 'EXTERIOR', 'LIVING_ROOM', 'BEDROOM', 'KITCHEN', 'BATHROOM', 'VIEW', 'FLOOR_PLANS', 'AMENITIES', 'OTHER', 'BROCHURE', 'VIDEO']),
  url: z.string().trim().min(1),
  s3Key: z.string().trim().min(1),
  mimeType: z.string().trim().min(1).max(100).optional().nullable(),
  uploadId: z.string().uuid().optional(),
  sizeBytes: z.number().int().min(1).max(Math.max(PROPERTY_MEDIA_MAX_IMAGE_BYTES, 500 * 1024 * 1024)).optional().nullable(),
  altText: z.string().trim().max(200).optional().nullable(),
  floorPlanTitle: z.string().trim().max(160).optional().nullable(),
  floorPlanBedroomCount: z.number().int().min(0).max(100).optional().nullable(),
})

export async function POST(req: Request) {
  const requestId = req.headers.get('x-request-id')?.slice(0, 128) || crypto.randomUUID()
  let context: { propertyId?: string; agentId?: string; uploadId?: string; s3Key?: string } = {}
  let stage = 'authentication'
  try {
    const auth = await requireAgentDraftSession()
    if (!auth.ok) {
      return NextResponse.json({ success: false, message: auth.message }, { status: auth.status })
    }
    context.agentId = auth.agentId

    stage = 'request_validation'
    const body = await req.json().catch(() => null)
    const parsed = BodySchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ success: false, message: 'Invalid data' }, { status: 400 })
    }

    const {
      propertyId,
      category,
      url,
      s3Key,
      mimeType,
      sizeBytes,
      altText,
      floorPlanTitle,
      floorPlanBedroomCount,
      uploadId,
    } = parsed.data
    context = { ...context, propertyId, uploadId, s3Key }

    const property = await (prisma as any).manualProperty.findFirst({ where: { id: propertyId, agentId: auth.agentId } })
    if (!property) {
      return NextResponse.json({ success: false, message: 'Not found' }, { status: 404 })
    }

    if (property.status !== 'DRAFT' && property.status !== 'REJECTED') {
      return NextResponse.json({ success: false, message: 'Cannot upload after submission' }, { status: 400 })
    }

    if (!s3Key.startsWith(`public/properties/${propertyId}/`) && !s3Key.startsWith(`private/properties/${propertyId}/`)) {
      return NextResponse.json({ success: false, message: 'Storage key is not authorized for this property' }, { status: 403 })
    }

    stage = 'storage_verification'
    let storedObject
    try {
      storedObject = await getStorageProvider().getFileMetadata(s3Key)
    } catch (error) {
      const missing = error instanceof StorageError && error.code === 'NOT_FOUND'
      console.error(JSON.stringify({
        event: 'manual_property_media_storage_verification_failed',
        requestId,
        propertyId,
        agentId: auth.agentId,
        uploadId: uploadId || null,
        storageProvider: 'gcs',
        stage,
        errorCode: error instanceof StorageError ? error.code : 'UNKNOWN',
      }))
      return NextResponse.json(
        {
          success: false,
          code: missing ? 'STORAGE_OBJECT_NOT_FOUND' : 'STORAGE_UNAVAILABLE',
          message: missing ? 'Uploaded object not found in storage. Please upload again.' : 'Storage verification is temporarily unavailable.',
        },
        { status: missing ? 404 : 503 },
      )
    }

    if (typeof sizeBytes === 'number' && storedObject.sizeBytes !== sizeBytes) {
      return NextResponse.json({ success: false, message: 'Uploaded file size does not match the selected file.' }, { status: 400 })
    }
    if (mimeType && storedObject.contentType !== mimeType.toLowerCase()) {
      return NextResponse.json({ success: false, message: 'Uploaded file content type does not match the selected file.' }, { status: 400 })
    }

    stage = 'database_persistence'
    if (uploadId) {
      const existingUpload = await (prisma as any).manualPropertyMedia.findUnique({
        where: { propertyId_uploadId: { propertyId, uploadId } },
        select: { s3Key: true, category: true, mimeType: true, sizeBytes: true },
      })
      if (
        existingUpload
        && (
          existingUpload.s3Key !== s3Key
          || existingUpload.category !== category
          || existingUpload.mimeType !== (mimeType || null)
          || existingUpload.sizeBytes !== (typeof sizeBytes === 'number' ? sizeBytes : null)
        )
      ) {
        return NextResponse.json({
          success: false,
          code: 'UPLOAD_ID_CONFLICT',
          message: 'This upload ID is already associated with different media. Start a new upload.',
        }, { status: 409 })
      }
    }

    if (category === 'COVER') {
      await (prisma as any).manualPropertyMedia.updateMany({ where: { propertyId, category: 'COVER' }, data: { category: 'EXTERIOR' } })
    }

    const last = await (prisma as any).manualPropertyMedia.aggregate({ where: { propertyId }, _max: { position: true } })

    const mediaData = {
      propertyId,
      category: category as any,
      url: buildAssetUrl(s3Key) || url,
      s3Key,
      mimeType: mimeType || null,
      sizeBytes: typeof sizeBytes === 'number' ? sizeBytes : null,
      altText: altText || null,
      floorPlanTitle: category === 'FLOOR_PLANS' ? floorPlanTitle || null : null,
      floorPlanBedroomCount: category === 'FLOOR_PLANS' ? floorPlanBedroomCount ?? null : null,
      position: (last._max.position ?? -1) + 1,
      ...(uploadId ? { uploadId } : {}),
    }
    const uploadedMedia = uploadId
      ? await (prisma as any).manualPropertyMedia.upsert({
          where: { propertyId_uploadId: { propertyId, uploadId } },
          create: mediaData,
          update: {
            category: mediaData.category,
            url: mediaData.url,
            s3Key: mediaData.s3Key,
            mimeType: mediaData.mimeType,
            sizeBytes: mediaData.sizeBytes,
            altText: mediaData.altText,
            floorPlanTitle: mediaData.floorPlanTitle,
            floorPlanBedroomCount: mediaData.floorPlanBedroomCount,
          },
        })
      : await (prisma as any).manualPropertyMedia.create({ data: mediaData })

    const media = await (prisma as any).manualPropertyMedia.findMany({
      where: { propertyId },
      orderBy: [{ category: 'asc' }, { position: 'asc' }, { createdAt: 'desc' }],
      select: { id: true, category: true, url: true, altText: true, position: true, mimeType: true, sizeBytes: true, createdAt: true },
    })

    return NextResponse.json({
      success: true,
      media,
      uploadedMedia: {
        id: uploadedMedia.id,
        category: uploadedMedia.category,
        url: uploadedMedia.url,
        altText: uploadedMedia.altText,
        position: uploadedMedia.position,
        mimeType: uploadedMedia.mimeType,
        sizeBytes: uploadedMedia.sizeBytes,
        createdAt: uploadedMedia.createdAt,
      },
    })
  } catch (error) {
    console.error(JSON.stringify({
      event: 'manual_property_media_finalize_failed',
      requestId,
      ...context,
      storageProvider: 'gcs',
      stage,
      errorCode: error instanceof StorageError ? error.code : 'UNKNOWN',
      error: error instanceof Error ? error.message : 'Unknown error',
    }))
    return NextResponse.json({ success: false, message: 'Failed to finalize upload' }, { status: 500 })
  }
}
