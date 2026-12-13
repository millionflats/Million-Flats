import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAgentProfileSession } from '@/lib/agentAuth'
import { buildAgentDocumentKey, uploadToS3Key, deleteFromS3 } from '@/lib/s3'
import { buildAssetUrl } from '@/lib/assetUrl'
import { buildApiErrorEnvelope, buildApiSuccessEnvelope } from '@/lib/api-response'

export const runtime = 'nodejs'

const VALID_DOC_TYPES = [
  'GOVERNMENT_ID',
  'REAL_ESTATE_LICENSE',
  'SELFIE_VERIFICATION',
  'ADDRESS_PROOF',
  'AGENCY_CERTIFICATE',
] as const

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
const MAX_SIZE_BYTES = 15 * 1024 * 1024

export async function POST(req: Request) {
  const auth = await requireAgentProfileSession()
  if (!auth.ok) {
    return NextResponse.json(buildApiErrorEnvelope(auth.message, 'UNAUTHORIZED'), { status: auth.status })
  }

  const form = await req.formData().catch(() => null)
  const documentType = String(form?.get('documentType') || '')
  const file = form?.get('file')

  if (!VALID_DOC_TYPES.includes(documentType as (typeof VALID_DOC_TYPES)[number])) {
    return NextResponse.json(buildApiErrorEnvelope('Invalid document type', 'INVALID_DOCUMENT_TYPE'), { status: 400 })
  }
  if (!file || !(file instanceof File)) {
    return NextResponse.json(buildApiErrorEnvelope('Missing document file', 'MISSING_FILE'), { status: 400 })
  }

  const mimeType = String(file.type || '').toLowerCase()
  if (!ALLOWED_MIME_TYPES.includes(mimeType)) {
    return NextResponse.json(buildApiErrorEnvelope('Only JPG, PNG, WebP images and PDF files are allowed.', 'INVALID_FILE_TYPE'), { status: 400 })
  }
  if (!file.size || file.size > MAX_SIZE_BYTES) {
    return NextResponse.json(buildApiErrorEnvelope('File size must be between 1 byte and 15MB.', 'FILE_TOO_LARGE'), { status: 400 })
  }

  const extension = mimeType === 'application/pdf'
    ? 'pdf'
    : mimeType === 'image/jpeg'
      ? 'jpg'
      : mimeType === 'image/png'
        ? 'png'
        : 'webp'
  const key = buildAgentDocumentKey({
    agentId: auth.agentId,
    documentType,
    ext: extension,
    contentType: mimeType,
  })

  try {
    const buffer = Buffer.from(await file.arrayBuffer())
    const uploaded = await uploadToS3Key({
      buffer,
      key,
      contentType: mimeType,
    })

    try {
      const document = await (prisma as any).$transaction(async (tx: any) => {
        const existing = await tx.agentDocument.findFirst({
          where: { agentId: auth.agentId, type: documentType },
          select: { id: true },
        })
        const data = {
          fileUrl: uploaded.key,
          s3Key: uploaded.key,
          fileName: file.name,
          mimeType,
          sizeBytes: file.size,
          status: 'PENDING',
          reviewedBy: null,
          reviewedAt: null,
          rejectionReason: null,
        }
        const saved = existing
          ? await tx.agentDocument.update({ where: { id: existing.id }, data })
          : await tx.agentDocument.create({
              data: {
                agentId: auth.agentId,
                type: documentType,
                ...data,
              },
            })

        const requiredDocs = await tx.agentDocument.findMany({
          where: { agentId: auth.agentId, type: { in: ['GOVERNMENT_ID'] } },
          select: { type: true },
        })
        if (requiredDocs.some((doc: { type: string }) => doc.type === 'GOVERNMENT_ID')) {
          await tx.agent.update({
            where: { id: auth.agentId },
            data: { status: 'DOCUMENTS_UPLOADED' as any },
          })
        }
        return saved
      })

      return NextResponse.json(buildApiSuccessEnvelope({
        document: {
          ...document,
          fileUrl: buildAssetUrl(document.fileUrl) || document.fileUrl,
        },
      }, 'Document uploaded'))
    } catch (error) {
      console.error('Agent document server upload database save failed:', error)
      try {
        await deleteFromS3(uploaded.key)
      } catch (cleanupError) {
        console.error('Agent document server upload cleanup failed:', cleanupError)
      }
      return NextResponse.json(buildApiErrorEnvelope('Failed to save document', 'DOCUMENT_SAVE_FAILED'), { status: 500 })
    }
  } catch (error) {
    console.error('Agent document server upload failed:', error)
    return NextResponse.json(buildApiErrorEnvelope('Upload failed. Please retry.', 'DOCUMENT_UPLOAD_FAILED'), { status: 500 })
  }
}
