import { NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireAgentProfileSession } from '@/lib/agentAuth'
import { buildApiErrorEnvelope, buildApiSuccessEnvelope } from '@/lib/api-response'
import { extractS3KeyFromUrl, getS3ObjectMetadata, s3DeleteObject } from '@/lib/s3'
import { verifyUploadProof } from '@/lib/upload-proof'

/**
 * GET  /api/agent/documents — list all documents for the authenticated agent
 * POST /api/agent/documents — submit a document after presigned upload
 * 
 * Body for POST: { documentType, fileUrl, s3Key?, fileName?, mimeType?, sizeBytes? }
 */

const VALID_DOC_TYPES = [
  'GOVERNMENT_ID',
  'REAL_ESTATE_LICENSE',
  'SELFIE_VERIFICATION',
  'ADDRESS_PROOF',
  'AGENCY_CERTIFICATE',
] as const

const REQUIRED_DOC_TYPES = ['GOVERNMENT_ID']

const SaveDocumentSchema = z.object({
  uploadId: z.string().uuid(),
  documentType: z.enum(VALID_DOC_TYPES),
  fileUrl: z.string().trim().min(1),
  s3Key: z.string().trim().min(1),
  proof: z.string().trim().min(1),
  expiresAt: z.string().datetime(),
  fileName: z.string().trim().max(160).optional(),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  sizeBytes: z.number().int().min(1).max(15 * 1024 * 1024),
})

export async function GET() {
  const auth = await requireAgentProfileSession()
  if (!auth.ok) {
    return NextResponse.json(buildApiErrorEnvelope(auth.message, 'UNAUTHORIZED'), { status: auth.status })
  }

  const agentId = auth.agentId

  // Fetch from both AgentDocument (new) and AgentVerification (legacy) for backward compatibility
  const [newDocs, legacyDocs] = await Promise.all([
    (prisma as any).agentDocument.findMany({
      where: { agentId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        type: true,
        fileUrl: true,
        s3Key: true,
        fileName: true,
        mimeType: true,
        sizeBytes: true,
        status: true,
        rejectionReason: true,
        reviewedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    (prisma as any).agentVerification.findMany({
      where: { agentId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        documentType: true,
        documentUrl: true,
        status: true,
        reviewedAt: true,
        createdAt: true,
      },
    }),
  ])

  // Normalize legacy docs to match new format
  const normalizedLegacy = (legacyDocs as any[]).map((d: any) => ({
    id: d.id,
    type: d.documentType,
    fileUrl: d.documentUrl,
    s3Key: null,
    fileName: null,
    mimeType: null,
    sizeBytes: null,
    status: d.status,
    rejectionReason: null,
    reviewedAt: d.reviewedAt,
    createdAt: d.createdAt,
    updatedAt: null,
    source: 'legacy',
  }))

  // Mark new docs source
  const normalizedNew = (newDocs as any[]).map((d: any) => ({
    ...d,
    type: d.type,
    source: 'agent_documents',
  }))

  // Merge, preferring new docs over legacy for same type
  const typeMap = new Map<string, any>()
  for (const doc of [...normalizedLegacy, ...normalizedNew]) {
    const existing = typeMap.get(doc.type)
    if (!existing || doc.source === 'agent_documents') {
      typeMap.set(doc.type, doc)
    }
  }

  const documents = Array.from(typeMap.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  )

  return NextResponse.json(buildApiSuccessEnvelope({ documents }))
}

export async function POST(req: Request) {
  const auth = await requireAgentProfileSession()
  if (!auth.ok) {
    return NextResponse.json(buildApiErrorEnvelope(auth.message, 'UNAUTHORIZED'), { status: auth.status })
  }

  const body = await req.json().catch(() => null)
  const parsed = SaveDocumentSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(buildApiErrorEnvelope('Invalid upload data', 'INVALID_REQUEST'), { status: 400 })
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
  const agentId = auth.agentId

  // Track if we need to clean up GCS object on failure
  let createdDocument: any = null
  let gcsKeyToCleanup: string | null = s3Key || null

  try {
    const expectedPrefix = `private/agents/${agentId}/documents/${documentType}/`
    if (!s3Key.startsWith(expectedPrefix)) {
      return NextResponse.json(buildApiErrorEnvelope('Invalid document storage key', 'INVALID_STORAGE_KEY'), { status: 400 })
    }

    const fileUrlKey = extractS3KeyFromUrl(fileUrl)
    if (fileUrlKey !== s3Key) {
      return NextResponse.json(buildApiErrorEnvelope('Document URL does not match the uploaded key', 'INVALID_FILE_URL'), { status: 400 })
    }

    const proofValid = verifyUploadProof(proof, {
      uploadId,
      identityId: agentId,
      key: s3Key,
      mimeType,
      sizeBytes,
      expiresAt,
    })
    if (!proofValid) {
      return NextResponse.json(buildApiErrorEnvelope('Invalid upload proof', 'INVALID_UPLOAD_PROOF'), { status: 400 })
    }

    let metadata
    try {
      metadata = await getS3ObjectMetadata({ key: s3Key })
    } catch {
      return NextResponse.json(buildApiErrorEnvelope('Unable to verify uploaded object', 'STORAGE_METADATA_UNAVAILABLE'), { status: 503 })
    }

    if (metadata.contentType !== mimeType || metadata.sizeBytes !== sizeBytes) {
      await cleanupGcsObject(s3Key)
      return NextResponse.json(buildApiErrorEnvelope('Uploaded object metadata does not match the request', 'STORAGE_METADATA_MISMATCH'), { status: 400 })
    }

    const existing = await (prisma as any).agentDocument.findFirst({
      where: { agentId, type: documentType },
      select: { id: true },
    })

    const result = await prisma.$transaction(async (tx: any) => {
      if (existing) {
        createdDocument = await tx.agentDocument.update({
          where: { id: existing.id },
          data: {
            fileUrl,
            s3Key: s3Key || null,
            fileName: fileName || null,
            mimeType: mimeType || null,
            sizeBytes: sizeBytes || null,
            status: 'PENDING',
            reviewedBy: null,
            reviewedAt: null,
            rejectionReason: null,
          },
        })
      } else {
        createdDocument = await tx.agentDocument.create({
          data: {
            agentId,
            type: documentType,
            fileUrl,
            s3Key: s3Key || null,
            fileName: fileName || null,
            mimeType: mimeType || null,
            sizeBytes: sizeBytes || null,
            status: 'PENDING',
          },
        })
      }

      const requiredDocs = await tx.agentDocument.findMany({
        where: { agentId, type: { in: REQUIRED_DOC_TYPES } },
        select: { type: true },
      })

      const hasAllRequired = REQUIRED_DOC_TYPES.every((t) =>
        (requiredDocs as any[]).some((d: any) => d.type === t)
      )

      if (hasAllRequired) {
        await tx.agent.update({
          where: { id: agentId },
          data: { status: 'DOCUMENTS_UPLOADED' as any },
        })
      }

      return createdDocument
    })

    // Success - no cleanup needed
    gcsKeyToCleanup = null
    return NextResponse.json(buildApiSuccessEnvelope({ document: result }), { status: 201 })
  } catch (err) {
    console.error('Failed to save agent document:', err)

    // Cleanup GCS object if DB transaction failed
    if (gcsKeyToCleanup) {
      await cleanupGcsObject(gcsKeyToCleanup)
    }

    return NextResponse.json(buildApiErrorEnvelope('Failed to save document', 'DOCUMENT_SAVE_FAILED'), { status: 500 })
  }
}

/**
 * Cleanup orphaned GCS object on transaction failure
 * Best-effort - logs error but doesn't fail the request
 */
async function cleanupGcsObject(key: string): Promise<void> {
  try {
    await s3DeleteObject(key)
    console.log(`[DOCUMENT_CLEANUP] Deleted orphaned GCS object: ${key}`)
  } catch (err) {
    console.error(`[DOCUMENT_CLEANUP] Failed to delete orphaned GCS object ${key}:`, err)
    // Don't throw - this is best-effort cleanup
  }
}
