import { NextRequest, NextResponse } from 'next/server'
import { buildApiSuccessEnvelope, buildApiErrorEnvelope } from '@/lib/api-response'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { createSignedPutUrlForKey } from '@/lib/s3'
import { randomUUID } from 'crypto'
import { z } from 'zod'
import { signUploadProof } from '@/lib/upload-proof'

const VALID_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
const MAX_SIZE_MB = 100
const MAX_SIZE_BYTES = MAX_SIZE_MB * 1024 * 1024

const VALID_DOC_TYPES = [
  'RERA_CERTIFICATE', 'GST_CERTIFICATE', 'PAN_CARD',
  'REGISTRATION_CERTIFICATE', 'AUTHORIZED_PERSON_ID', 'BROCHURE', 'OTHER',
]

const BodySchema = z.object({
  uploadId: z.string().uuid(),
  documentType: z.enum(VALID_DOC_TYPES as [string, ...string[]]),
  fileName: z.string().trim().min(1).max(160),
  mimeType: z.enum(VALID_MIME_TYPES as [string, ...string[]]),
  sizeBytes: z.number().int().min(1).max(MAX_SIZE_BYTES),
})

/**
 * POST /api/developer/documents/presign
 * Returns a pre-signed S3 PUT URL for direct document upload from the browser.
 * The client uploads to S3 directly, then calls /api/developer/documents to save the record.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const userId = (session.user as any)?.id
  if ((session.user as any)?.role !== 'DEVELOPER') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const parsed = BodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid upload details' }, { status: 400 })
  }
  const { uploadId, documentType, mimeType, sizeBytes } = parsed.data

  const ext = mimeType === 'application/pdf' ? 'pdf'
    : mimeType === 'image/jpeg' ? 'jpg'
    : mimeType === 'image/png' ? 'png'
    : 'webp'

  const s3Key = `private/developer-documents/${userId}/${documentType}/${randomUUID()}.${ext}`
  const signed = await createSignedPutUrlForKey({
    key: s3Key,
    contentType: mimeType,
    cacheControl: 'private, no-store',
    expiresInSeconds: 300,
  })
  const expiresAt = new Date(Date.now() + signed.expiresIn * 1000).toISOString()
  const proof = signUploadProof({
    uploadId,
    identityId: userId,
    key: s3Key,
    mimeType,
    sizeBytes,
    expiresAt,
  })
  const uploadUrl = signed.uploadUrl
  const fileUrl = signed.objectUrl

  return NextResponse.json(buildApiSuccessEnvelope({
    uploadUrl,
    fileUrl,
    objectUrl: fileUrl,
    key: s3Key,
    uploadId,
    proof,
    expiresAt,
  }, 'Upload ready'))
}
