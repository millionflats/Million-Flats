import { NextRequest, NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/adminAuth'
import { buildProjectMediaTypeKey, createSignedPutUrlForKey } from '@/lib/s3'
import { prisma } from '@/lib/prisma'
import { PROJECT_MEDIA_CATEGORY_VALUES } from '@/lib/projectMediaTaxonomy'
import { StorageError } from '@/lib/storage/storage.errors'

export const runtime = 'nodejs'

const IMAGE_MAX_SIZE = Number(process.env.PROJECT_IMAGE_MAX_SIZE_BYTES) || 100 * 1024 * 1024
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/avif']
const ALLOWED_FLOOR_PLAN_TYPES = [...ALLOWED_IMAGE_TYPES, 'image/svg+xml', 'application/pdf']
const VALID_CATEGORIES = PROJECT_MEDIA_CATEGORY_VALUES

function extensionMatchesContentType(fileName: string, contentType: string) {
  const extension = String(fileName || '').trim().toLowerCase().split('.').pop() || ''
  const allowed: Record<string, string[]> = {
    'image/jpeg': ['jpg', 'jpeg'],
    'image/jpg': ['jpg', 'jpeg'],
    'image/png': ['png'],
    'image/webp': ['webp'],
    'image/avif': ['avif'],
    'image/svg+xml': ['svg'],
    'application/pdf': ['pdf'],
  }
  return Boolean(extension && allowed[contentType.toLowerCase()]?.includes(extension))
}

/**
 * POST /api/admin/projects/[id]/media/presign
 *
 * Returns a pre-signed S3 PUT URL for direct media upload.
 * The client uploads the image directly to S3, then must call /api/admin/projects/[id]/media/finalize
 * to record the media metadata in the database.
 *
 * Body:
 * {
 *   fileName: string,
 *   fileSizeBytes: number,
 *   contentType: string (e.g. "image/jpeg"),
 *   category: string (hero|exterior|amenities|lifestyle|floor_plan|other)
 *   unitTypeId?: string
 * }
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAdminSession()
  if (!auth.ok) {
    return NextResponse.json({ success: false, message: auth.message }, { status: auth.status })
  }

  const requestId = req.headers.get('x-request-id')?.slice(0, 128) || crypto.randomUUID()
  let stage = 'request_validation'
  let uploadContext: Record<string, unknown> = { projectId: params.id, userId: auth.userId }
  try {
    const { fileName, fileSizeBytes, contentType, category, unitTypeId, uploadId } = await req.json()
    uploadContext = {
      ...uploadContext,
      uploadId: typeof uploadId === 'string' ? uploadId : null,
      fileName: typeof fileName === 'string' ? fileName.slice(0, 160) : null,
      fileSizeBytes: typeof fileSizeBytes === 'number' ? fileSizeBytes : null,
      contentType: typeof contentType === 'string' ? contentType.slice(0, 100) : null,
      category: typeof category === 'string' ? category.slice(0, 40) : null,
    }

    if (typeof uploadId !== 'string' || !/^[0-9a-f-]{36}$/i.test(uploadId)) {
      return NextResponse.json({ success: false, message: 'A valid upload ID is required' }, { status: 400 })
    }

    // Validate inputs
    if (!fileName || typeof fileName !== 'string' || fileName.trim() === '') {
      return NextResponse.json(
        { success: false, message: 'fileName is required' },
        { status: 400 }
      )
    }

    if (!contentType || typeof contentType !== 'string') {
      return NextResponse.json(
        { success: false, message: 'contentType is required' },
        { status: 400 }
      )
    }

    const allowedTypes = String(category || '').toLowerCase() === 'floor_plan'
      ? ALLOWED_FLOOR_PLAN_TYPES
      : ALLOWED_IMAGE_TYPES

    if (!allowedTypes.includes(contentType.toLowerCase())) {
      return NextResponse.json(
        {
          success: false,
          message: `Unsupported file type for ${String(category).toLowerCase() || 'media'} (${allowedTypes.join(', ')})`,
        },
        { status: 400 }
      )
    }
    if (!extensionMatchesContentType(fileName, contentType)) {
      return NextResponse.json({ success: false, message: 'File extension does not match its declared media type' }, { status: 400 })
    }

    if (!fileSizeBytes || typeof fileSizeBytes !== 'number' || fileSizeBytes <= 0) {
      return NextResponse.json(
        { success: false, message: 'fileSizeBytes must be a positive number' },
        { status: 400 }
      )
    }

    // Validate file size
    if (fileSizeBytes > IMAGE_MAX_SIZE) {
      const maxMB = Math.floor(IMAGE_MAX_SIZE / 1024 / 1024)
      return NextResponse.json(
        {
          success: false,
          message: `File exceeds the maximum size of ${maxMB}MB`,
        },
        { status: 413 }
      )
    }

    // Validate category
    if (!category || !VALID_CATEGORIES.includes(category.toLowerCase())) {
      return NextResponse.json(
        {
          success: false,
          message: `Invalid category. Must be one of: ${VALID_CATEGORIES.join(', ')}`,
        },
        { status: 400 }
      )
    }

    if (String(category).toLowerCase() === 'floor_plan') {
      const normalizedUnitTypeId = String(unitTypeId || '').trim()
      if (!normalizedUnitTypeId) {
        return NextResponse.json({ success: false, message: 'unitTypeId is required for floor plan uploads' }, { status: 400 })
      }

      const unitType = await (prisma as any).projectUnitType.findFirst({
        where: { id: normalizedUnitTypeId, projectId: params.id },
        select: { id: true },
      })

      if (!unitType) {
        return NextResponse.json({ success: false, message: 'Unit type not found for this project' }, { status: 400 })
      }

      const existingFloorPlan = await (prisma as any).projectFloorPlan.findFirst({
        where: { projectId: params.id, unitTypeId: normalizedUnitTypeId },
        select: { id: true },
      })
      const floorPlanCount = await (prisma as any).projectFloorPlan.count({ where: { projectId: params.id } })
      if (!existingFloorPlan && floorPlanCount >= 2) {
        return NextResponse.json({ success: false, message: 'A project can have at most 2 floor plans' }, { status: 409 })
      }
    }

    // Verify project exists and get developer/project info for S3 key
    const project = await (prisma as any).project.findUnique({
      where: { id: params.id },
      select: { id: true, slug: true, developer: { select: { slug: true } } },
    })

    if (!project) {
      return NextResponse.json(
        { success: false, message: 'Project not found' },
        { status: 404 }
      )
    }

    // Build S3 key
    const s3Key = buildProjectMediaTypeKey({
      developerSlug: project.developer?.slug,
      projectSlug: project.slug,
      originalName: `${uploadId}-${fileName}`,
      contentType,
      mediaType: category.toLowerCase(),
    })

    stage = 'signed_url_generation'
    const signed = await createSignedPutUrlForKey({
      key: s3Key,
      contentType,
      cacheControl: 'public, max-age=31536000, immutable',
      expiresInSeconds: 600,
    })
    const uploadUrl = signed.uploadUrl

    return NextResponse.json({
      success: true,
      uploadUrl,
      s3Key,
      expiresIn: 600,
    })
  } catch (err: any) {
    console.error(JSON.stringify({
      event: 'project_media_presign_failed',
      requestId,
      ...uploadContext,
      storageProvider: 'gcs',
      stage,
      httpStatus: 503,
      errorCode: err instanceof StorageError ? err.code : 'UNKNOWN',
      error: err instanceof Error ? err.message.replace(/https?:\/\/\S+/gi, '[redacted-url]').slice(0, 240) : 'Unknown error',
    }))
    return NextResponse.json(
      { success: false, code: 'STORAGE_PRESIGN_FAILED', message: 'The upload service could not prepare this file. Please retry shortly.' },
      { status: 503 }
    )
  }
}
