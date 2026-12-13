import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { signUploadProof } from '@/lib/upload-proof'

const mockRequireAgentProfileSession = jest.fn<(...args: any[]) => Promise<any>>()
const mockCreateSignedPutUrlForKey = jest.fn<(...args: any[]) => Promise<any>>()
const mockGetS3ObjectMetadata = jest.fn<(...args: any[]) => Promise<any>>()
const mockS3DeleteObject = jest.fn<(...args: any[]) => Promise<any>>()
const mockBuildAgentDocumentKey = jest.fn<(...args: any[]) => string>()
const mockExtractS3KeyFromUrl = jest.fn<(...args: any[]) => string | null>()
const mockAgentDocumentFindFirst = jest.fn<(...args: any[]) => Promise<any>>()
const mockAgentDocumentCreate = jest.fn<(...args: any[]) => Promise<any>>()
const mockAgentDocumentFindMany = jest.fn<(...args: any[]) => Promise<any>>()
const mockAgentUpdate = jest.fn<(...args: any[]) => Promise<any>>()
const mockTransaction = jest.fn<(...args: any[]) => Promise<any>>()

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}))

jest.mock('@/lib/agentAuth', () => ({
  requireAgentProfileSession: (...args: unknown[]) => mockRequireAgentProfileSession(...args),
}))

jest.mock('@/lib/prisma', () => ({
  prisma: {
    agentDocument: {
      findFirst: (...args: unknown[]) => mockAgentDocumentFindFirst(...args),
    },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
  },
}))

jest.mock('@/lib/s3', () => ({
  buildAgentDocumentKey: (...args: unknown[]) => mockBuildAgentDocumentKey(...args),
  createSignedPutUrlForKey: (...args: unknown[]) => mockCreateSignedPutUrlForKey(...args),
  getS3ObjectMetadata: (...args: unknown[]) => mockGetS3ObjectMetadata(...args),
  s3DeleteObject: (...args: unknown[]) => mockS3DeleteObject(...args),
  extractS3KeyFromUrl: (...args: unknown[]) => mockExtractS3KeyFromUrl(...args),
}))

import { POST as presign } from '@/app/api/agent/documents/presign/route'
import { POST as saveDocument } from '@/app/api/agent/documents/route'

const agentId = 'agent-1'
const uploadId = '11111111-1111-4111-8111-111111111111'
const key = `private/agents/${agentId}/documents/GOVERNMENT_ID/123-file.pdf`
const expiresAt = new Date(Date.now() + 600_000).toISOString()

function request(body: unknown) {
  return new Request('https://millionflats.test/api/agent/documents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('agent document upload', () => {
  beforeEach(() => {
    process.env.UPLOAD_PROOF_SECRET = 'test-upload-proof-secret'
    jest.clearAllMocks()
    mockRequireAgentProfileSession.mockResolvedValue({ ok: true, agentId, role: 'AGENT' })
    mockBuildAgentDocumentKey.mockReturnValue(key)
    mockCreateSignedPutUrlForKey.mockResolvedValue({
      uploadUrl: 'https://storage.test/upload',
      expiresIn: 600,
    })
    mockExtractS3KeyFromUrl.mockImplementation((value: string) => value)
    mockS3DeleteObject.mockResolvedValue({ success: true })
    mockAgentDocumentFindFirst.mockResolvedValue(null)
  })

  afterEach(() => {
    delete process.env.UPLOAD_PROOF_SECRET
  })

  it('returns a server-signed proof for the exact upload context', async () => {
    const response = await presign(request({
      uploadId,
      documentType: 'GOVERNMENT_ID',
      filename: 'identity.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
    }))

    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json).toMatchObject({
      success: true,
      data: {
        uploadId,
        key,
        proof: expect.any(String),
        expiresAt: expect.any(String),
      },
    })
  })

  it('rejects and deletes an object whose metadata does not match the proof', async () => {
    const proof = signUploadProof({
      uploadId,
      identityId: agentId,
      key,
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      expiresAt,
    })
    mockGetS3ObjectMetadata.mockResolvedValue({
      contentType: 'application/pdf',
      sizeBytes: 2048,
    })

    const response = await saveDocument(request({
      uploadId,
      documentType: 'GOVERNMENT_ID',
      fileUrl: key,
      s3Key: key,
      proof,
      expiresAt,
      mimeType: 'application/pdf',
      sizeBytes: 1024,
    }))

    expect(response.status).toBe(400)
    expect(mockS3DeleteObject).toHaveBeenCalledWith(key)
    expect(mockTransaction).not.toHaveBeenCalled()
  })

  it('rejects a key outside the authenticated agent namespace', async () => {
    const response = await saveDocument(request({
      uploadId,
      documentType: 'GOVERNMENT_ID',
      fileUrl: 'private/agents/other-agent/documents/GOVERNMENT_ID/file.pdf',
      s3Key: 'private/agents/other-agent/documents/GOVERNMENT_ID/file.pdf',
      proof: 'proof',
      expiresAt,
      mimeType: 'application/pdf',
      sizeBytes: 1024,
    }))

    expect(response.status).toBe(400)
    expect(mockGetS3ObjectMetadata).not.toHaveBeenCalled()
  })

  it('saves the document only after exact metadata verification', async () => {
    const proof = signUploadProof({
      uploadId,
      identityId: agentId,
      key,
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      expiresAt,
    })
    mockGetS3ObjectMetadata.mockResolvedValue({
      contentType: 'application/pdf',
      sizeBytes: 1024,
    })
    mockTransaction.mockImplementation(async (operation: (tx: unknown) => Promise<unknown>) => operation({
      agentDocument: {
        create: mockAgentDocumentCreate,
        findMany: mockAgentDocumentFindMany,
      },
      agent: {
        update: mockAgentUpdate,
      },
    }))
    mockAgentDocumentCreate.mockResolvedValue({ id: 'document-1', type: 'GOVERNMENT_ID' })
    mockAgentDocumentFindMany.mockResolvedValue([{ type: 'GOVERNMENT_ID' }])
    mockAgentUpdate.mockResolvedValue({ id: agentId })

    const response = await saveDocument(request({
      uploadId,
      documentType: 'GOVERNMENT_ID',
      fileUrl: key,
      s3Key: key,
      proof,
      expiresAt,
      fileName: 'identity.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
    }))

    expect(response.status).toBe(201)
    expect(mockAgentDocumentCreate).toHaveBeenCalled()
    expect(mockAgentUpdate).toHaveBeenCalled()
  })
})
