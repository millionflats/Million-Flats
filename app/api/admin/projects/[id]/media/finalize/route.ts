import { NextRequest, NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/adminAuth'
import { prisma } from '@/lib/prisma'
import { buildCdnAssetUrl } from '@/lib/s3'
import { getStorageProvider } from '@/lib/storage'
import { PROJECT_MEDIA_CATEGORY_VALUES, projectMediaCategoryToEnum } from '@/lib/projectMediaTaxonomy'
import { revalidatePath } from 'next/cache'
import { validateStoredMediaSignature } from '@/lib/media/validateMedia'
import { StorageError } from '@/lib/storage/storage.errors'

export const runtime = 'nodejs'

const VALID_CATEGORIES = PROJECT_MEDIA_CATEGORY_VALUES
const IMAGE_MAX_SIZE = Number(process.env.PROJECT_IMAGE_MAX_SIZE_BYTES) || 100 * 1024 * 1024
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/avif']
const ALLOWED_FLOOR_PLAN_TYPES = [...ALLOWED_IMAGE_TYPES, 'image/svg+xml', 'application/pdf']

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
  return Boolean(extension && allowed[contentType]?.includes(extension))
}

function sanitizeError(error: unknown) {
  const message = error instanceof Error ? error.message : 'Unknown error'
  return message.replace(/https?:\/\/\S+/gi, '[redacted-url]').slice(0, 240)
}


/**
 * POST /api/admin/projects/[id]/media/finalize
 *
 * Called after the client has successfully uploaded an image to S3 via presigned URL.
 * Records the media metadata in the database.
 *
 * Body:
 * {
 *   s3Key: string,
 *   fileName: string,
 *   fileSizeBytes: number,
 *   contentType?: string,
 *   category: string,
 *   label?: string,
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
    const { s3Key, fileName, fileSizeBytes, contentType, category, label, unitTypeId, sortOrder, uploadId } = await req.json()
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
    if (!s3Key || typeof s3Key !== 'string') {
      return NextResponse.json(
        { success: false, message: 's3Key is required' },
        { status: 400 }
      )
    }

    if (!fileName || typeof fileName !== 'string') {
      return NextResponse.json(
        { success: false, message: 'fileName is required' },
        { status: 400 }
      )
    }

    if (typeof fileSizeBytes !== 'number' || fileSizeBytes <= 0) {
      return NextResponse.json(
        { success: false, message: 'fileSizeBytes must be a positive number' },
        { status: 400 }
      )
    }

    if (!category || !VALID_CATEGORIES.includes(category.toLowerCase() as any)) {
      return NextResponse.json(
        { success: false, message: `Invalid category. Must be one of: ${VALID_CATEGORIES.join(', ')}` },
        { status: 400 }
      )
    }

    const normalizedContentType = String(contentType || '').trim().toLowerCase()
    const allowedTypes = String(category).toLowerCase() === 'floor_plan'
      ? ALLOWED_FLOOR_PLAN_TYPES
      : ALLOWED_IMAGE_TYPES
    if (!allowedTypes.includes(normalizedContentType) || !extensionMatchesContentType(fileName, normalizedContentType)) {
      return NextResponse.json({ success: false, code: 'INVALID_MEDIA_TYPE', message: 'File type and extension are not supported for this category.' }, { status: 400 })
    }
    if (fileSizeBytes > IMAGE_MAX_SIZE) {
      return NextResponse.json({ success: false, code: 'FILE_TOO_LARGE', message: `File exceeds the maximum size of ${Math.floor(IMAGE_MAX_SIZE / 1024 / 1024)}MB.` }, { status: 413 })
    }

    // Server-side validation: unitTypeId required and must belong to this project
    if (String(category).toLowerCase() === 'floor_plan') {
      const normalizedUnitTypeId = String(unitTypeId || '').trim()
      if (!normalizedUnitTypeId) {
        return NextResponse.json({ success: false, message: 'unitTypeId is required for floor plan uploads' }, { status: 400 })
      }

      const unitType = await (prisma as any).projectUnitType.findFirst({
        where: { id: normalizedUnitTypeId, projectId: params.id },
        select: { id: true, unitType: true, bedrooms: true, bathrooms: true },
      })

      if (!unitType) {
        return NextResponse.json({ success: false, message: 'Unit type not found for this project' }, { status: 400 })
      }
    }

    stage = 'project_authorization'
    // Verify project exists
    const project = await (prisma as any).project.findUnique({
      where: { id: params.id },
      select: { id: true, slug: true },
    })

    if (!project) {
      return NextResponse.json(
        { success: false, message: 'Project not found' },
        { status: 404 }
      )
    }

    const projectSlug = String(project.slug || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-')
    if (!s3Key.startsWith('public/projects/') || !s3Key.includes(`/${projectSlug}/`)) {
      return NextResponse.json({ success: false, message: 'Storage key is not authorized for this project' }, { status: 403 })
    }
    stage = 'storage_verification'
    let storedObject
    try {
      storedObject = await getStorageProvider().getFileMetadata(s3Key)
    } catch (error) {
      const missing = error instanceof StorageError && error.code === 'NOT_FOUND'
      console.error(JSON.stringify({
        event: 'project_media_storage_verification_failed',
        requestId,
        ...uploadContext,
        storageProvider: 'gcs',
        stage,
        httpStatus: missing ? 404 : 503,
        errorCode: error instanceof StorageError ? error.code : 'UNKNOWN',
        error: sanitizeError(error),
      }))
      return NextResponse.json(
        {
          success: false,
          code: missing ? 'STORAGE_OBJECT_NOT_FOUND' : 'STORAGE_UNAVAILABLE',
          message: missing ? 'Uploaded storage object was not found. Please retry the file upload.' : 'Storage verification is temporarily unavailable. Retry registration shortly.',
        },
        { status: missing ? 404 : 503 },
      )
    }
    if (storedObject.sizeBytes !== fileSizeBytes) {
      return NextResponse.json({ success: false, message: 'Uploaded file size does not match the authorized file size' }, { status: 400 })
    }
    if (storedObject.contentType !== normalizedContentType) {
      return NextResponse.json({ success: false, code: 'STORAGE_CONTENT_TYPE_MISMATCH', message: 'Uploaded file content type does not match the authorized type.' }, { status: 400 })
    }
    const signature = await validateStoredMediaSignature(s3Key, normalizedContentType)
    if (!signature.ok) return NextResponse.json({ success: false, message: signature.error || 'Image processing failed' }, { status: 400 })

    stage = 'database_persistence'
    const categoryEnum = projectMediaCategoryToEnum(category)
    if (categoryEnum !== 'FLOOR_PLAN') {
      const existingUpload = await (prisma as any).projectMedia.findUnique({
        where: { projectId_uploadId: { projectId: params.id, uploadId } },
        select: { s3Key: true, fileName: true, fileSize: true, mimeType: true, category: true },
      })
      if (
        existingUpload
        && (
          existingUpload.s3Key !== s3Key
          || existingUpload.fileName !== fileName
          || existingUpload.fileSize !== fileSizeBytes
          || existingUpload.mimeType !== normalizedContentType
          || existingUpload.category !== categoryEnum
        )
      ) {
        return NextResponse.json({
          success: false,
          code: 'UPLOAD_ID_CONFLICT',
          message: 'This upload ID is already associated with different media. Start a new upload.',
        }, { status: 409 })
      }
    }

    if (categoryEnum === 'HERO') {
      const existingHero = await (prisma as any).projectMedia.findFirst({
        where: { projectId: params.id, category: 'HERO' },
      })
      if (existingHero) {
        await (prisma as any).projectMedia.update({
          where: { id: existingHero.id },
          data: { category: null, mediaType: 'hero' },
        })
      }
    }

    // Determine MIME type
    const mimeType = String(contentType || '').trim().toLowerCase() ||
      (fileName.match(/\.pdf$/i) ? 'application/pdf' :
       fileName.match(/\.svg$/i) ? 'image/svg+xml' :
       fileName.match(/\.png$/i) ? 'image/png' :
       fileName.match(/\.webp$/i) ? 'image/webp' :
       'image/jpeg')

    // Create media record
    let media: any = null

    if (String(category).toLowerCase() === 'floor_plan') {
      const normalizedUnitTypeId = String(unitTypeId || '').trim()
      const unitType = await (prisma as any).projectUnitType.findFirst({
        where: { id: normalizedUnitTypeId, projectId: params.id },
        select: { id: true, unitType: true, bedrooms: true, bathrooms: true },
      })

      // Find the first variant for backward compatibility
      const variant = await (prisma as any).projectUnitVariant.findFirst({
        where: { projectId: params.id, unitTypeId: normalizedUnitTypeId },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      })

      const publicUrl = buildCdnAssetUrl({ key: s3Key }) || s3Key
      const floorPlanData = {
        unitTypeId: normalizedUnitTypeId,
        unitVariantId: variant?.id || null,
        unitType: unitType?.unitType || 'Floor Plan',
        bedrooms: unitType?.bedrooms ?? null,
        bathrooms: unitType?.bathrooms ?? null,
        imageUrl: publicUrl,
        s3Key,
        fileName,
        mimeType,
        fileSize: fileSizeBytes,
      }

      const existingFloorPlan = await (prisma as any).projectFloorPlan.findFirst({
        where: { projectId: params.id, unitTypeId: normalizedUnitTypeId },
        select: { id: true, s3Key: true },
      })
      const createdFloorPlan = await (prisma as any).$transaction(async (tx: any) => {
        if (!existingFloorPlan) {
          const count = await tx.projectFloorPlan.count({ where: { projectId: params.id } })
          if (count >= 2) throw new Error('FLOOR_PLAN_LIMIT_REACHED')
        }
        return existingFloorPlan
          ? tx.projectFloorPlan.update({ where: { id: existingFloorPlan.id }, data: floorPlanData })
          : tx.projectFloorPlan.create({ data: { projectId: params.id, ...floorPlanData } })
      }, { isolationLevel: 'Serializable' })
      media = createdFloorPlan

      if (existingFloorPlan?.s3Key && existingFloorPlan.s3Key !== s3Key) {
        const { deleteFromS3 } = await import('@/lib/s3')
        try {
          await deleteFromS3(existingFloorPlan.s3Key)
        } catch (s3Err) {
          console.error('[finalize] Old S3 cleanup failed (non-blocking):', s3Err)
        }
      }
    } else {
      media = await (prisma as any).projectMedia.upsert({
        where: { projectId_uploadId: { projectId: params.id, uploadId } },
        create: {
          projectId: params.id,
          uploadId,
          mediaUrl: s3Key,
          mediaType: category.toLowerCase(),
          category: categoryEnum,
          label: label?.trim() || fileName,
          s3Key,
          fileName,
          mimeType,
          fileSize: fileSizeBytes,
          sortOrder: Number.isInteger(sortOrder) && sortOrder >= 0 ? sortOrder : 0,
        },
        update: {
          mediaUrl: s3Key,
          mediaType: category.toLowerCase(),
          category: categoryEnum,
          label: label?.trim() || fileName,
          s3Key,
          fileName,
          mimeType,
          fileSize: fileSizeBytes,
          sortOrder: Number.isInteger(sortOrder) && sortOrder >= 0 ? sortOrder : 0,
        },
      })
    }

    if (categoryEnum === 'HERO') {
      const publicUrl = buildCdnAssetUrl({ key: s3Key }) || s3Key
      await (prisma as any).project.update({
        where: { id: params.id },
        data: { coverImage: publicUrl },
      })
    }

    stage = 'cache_revalidation'
    revalidatePath('/projects')
    revalidatePath(`/projects/${project.slug}`)
    revalidatePath(`/admin/projects/${params.id}`)

    return NextResponse.json({
      success: true,
      media: {
        id: media.id,
        mediaUrl: media.mediaUrl || media.imageUrl || s3Key,
        category: media.category || 'floor_plan',
        label: media.label || null,
        sortOrder: media.sortOrder ?? null,
        fileName: media.fileName || fileName,
        mimeType: media.mimeType || mimeType,
        fileSize: media.fileSize ?? fileSizeBytes,
        uploadId,
      },
    })
  } catch (err: any) {
    console.error(JSON.stringify({
      event: 'project_media_finalize_failed',
      requestId,
      ...uploadContext,
      storageProvider: 'gcs',
      stage,
      httpStatus: 500,
      errorCode: err instanceof StorageError ? err.code : 'UNKNOWN',
      error: sanitizeError(err),
    }))
    if ((err instanceof Error && err.message === 'FLOOR_PLAN_LIMIT_REACHED') || err?.code === 'P2034') {
      return NextResponse.json({ success: false, message: 'A project can have at most 2 floor plans' }, { status: 409 })
    }
    return NextResponse.json(
      { success: false, message: 'Failed to finalize media upload' },
      { status: 500 }
    )
  }
}

