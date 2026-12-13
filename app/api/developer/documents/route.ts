import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { extractS3KeyFromUrl, getS3ObjectMetadata, s3DeleteObject } from '@/lib/s3'
import { verifyUploadProof } from '@/lib/upload-proof'
import { z } from 'zod'

/**
 * POST /api/developer/documents
 * Saves a document record after successful S3 upload.
 * Called by the verification page after the file has been PUT to S3.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const userId = (session.user as any)?.id
  if ((session.user as any)?.role !== 'DEVELOPER') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const profile = await (prisma as any).developerProfile.findUnique({
    where: { userId },
    select: { id: true, onboardingStatus: true },
  })
  if (!profile) return NextResponse.json({ error: 'Developer profile not found' }, { status: 404 })

  const VALID_TYPES = [
    'RERA_CERTIFICATE', 'GST_CERTIFICATE', 'PAN_CARD',
    'REGISTRATION_CERTIFICATE', 'AUTHORIZED_PERSON_ID', 'BROCHURE', 'OTHER',
  ]
  const BodySchema = z.object({
    uploadId: z.string().uuid(),
    documentType: z.enum(VALID_TYPES as [string, ...string[]]),
    fileUrl: z.string().trim().min(1),
    s3Key: z.string().trim().min(1),
    proof: z.string().trim().min(1),
    expiresAt: z.string().datetime(),
    fileName: z.string().trim().max(160).optional(),
    mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
    sizeBytes: z.number().int().min(1).max(10 * 1024 * 1024),
  })
  const parsed = BodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid upload details' }, { status: 400 })
  }
  const {
    uploadId,
    documentType,
    fileUrl,
    s3Key,
    proof,
    expiresAt,
    fileName,
    mimeType,
    sizeBytes,
  } = parsed.data

  const expectedPrefix = `private/developer-documents/${userId}/${documentType}/`
  if (!s3Key.startsWith(expectedPrefix)) {
    return NextResponse.json({ error: 'Invalid document storage key' }, { status: 400 })
  }
  if (extractS3KeyFromUrl(fileUrl) !== s3Key) {
    return NextResponse.json({ error: 'Document URL does not match the uploaded key' }, { status: 400 })
  }
  if (!verifyUploadProof(proof, {
    uploadId,
    identityId: userId,
    key: s3Key,
    mimeType,
    sizeBytes,
    expiresAt,
  })) {
    return NextResponse.json({ error: 'Invalid upload proof' }, { status: 400 })
  }

  let metadata
  try {
    metadata = await getS3ObjectMetadata({ key: s3Key })
  } catch {
    return NextResponse.json({ error: 'Unable to verify uploaded object' }, { status: 503 })
  }
  if (metadata.contentType !== mimeType || metadata.sizeBytes !== sizeBytes) {
    await cleanupGcsObject(s3Key)
    return NextResponse.json({ error: 'Uploaded object metadata does not match the request' }, { status: 400 })
  }

  let existing
  try {
    existing = await (prisma as any).developerDocument.findFirst({
      where: { developerProfileId: profile.id, documentType },
      select: { id: true },
    })
  } catch (error) {
    console.error('Failed to load existing developer document:', error)
    await cleanupGcsObject(s3Key)
    return NextResponse.json({ error: 'Failed to save document' }, { status: 500 })
  }

  try {
    const document = await prisma.$transaction(async (tx: any) => {
      const nextDocument = existing
        ? await tx.developerDocument.update({
            where: { id: existing.id },
            data: {
              fileUrl,
              s3Key,
              fileName: fileName || null,
              mimeType,
              sizeBytes,
              verificationStatus: 'PENDING',
              rejectionReason: null,
              uploadedAt: new Date(),
            },
          })
        : await tx.developerDocument.create({
            data: {
              developerProfileId: profile.id,
              documentType,
              fileUrl,
              s3Key,
              fileName: fileName || null,
              mimeType,
              sizeBytes,
              verificationStatus: 'PENDING',
            },
          })

      if (profile.onboardingStatus === 'PROFILE_COMPLETED') {
        await tx.developerProfile.update({
          where: { id: profile.id },
          data: { onboardingStatus: 'DOCUMENTS_UPLOADED' },
        })
      }

      return nextDocument
    })

    return NextResponse.json({ document }, { status: existing ? 200 : 201 })
  } catch (error) {
    console.error('Failed to save developer document:', error)
    await cleanupGcsObject(s3Key)
    return NextResponse.json({ error: 'Failed to save document' }, { status: 500 })
  }
}

async function cleanupGcsObject(key: string) {
  try {
    await s3DeleteObject(key)
  } catch (error) {
    console.error(`Failed to delete orphaned developer document ${key}:`, error)
  }
}

/**
 * GET /api/developer/documents
 * Returns all documents for the authenticated developer.
 */
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const userId = (session.user as any)?.id
  if ((session.user as any)?.role !== 'DEVELOPER') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const profile = await (prisma as any).developerProfile.findUnique({
    where: { userId }, select: { id: true },
  })
  if (!profile) return NextResponse.json({ documents: [] })

  const documents = await (prisma as any).developerDocument.findMany({
    where: { developerProfileId: profile.id },
    orderBy: { createdAt: 'desc' },
  })

  return NextResponse.json({ documents })
}
