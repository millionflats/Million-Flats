import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { signUploadProof } from '@/lib/upload-proof'

const mockGetServerSession = jest.fn<(...args: any[]) => Promise<any>>()
const mockProfileFindUnique = jest.fn<(...args: any[]) => Promise<any>>()
const mockDocumentFindFirst = jest.fn<(...args: any[]) => Promise<any>>()
const mockDocumentCreate = jest.fn<(...args: any[]) => Promise<any>>()
const mockProfileUpdate = jest.fn<(...args: any[]) => Promise<any>>()
const mockTransaction = jest.fn<(...args: any[]) => Promise<any>>()
const mockCreateSignedPutUrlForKey = jest.fn<(...args: any[]) => Promise<any>>()
const mockGetS3ObjectMetadata = jest.fn<(...args: any[]) => Promise<any>>()
const mockS3DeleteObject = jest.fn<(...args: any[]) => Promise<any>>()
const mockExtractS3KeyFromUrl = jest.fn<(...args: any[]) => string | null>()

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}))

jest.mock('next-auth', () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}))

jest.mock('@/lib/auth', () => ({ authOptions: {} }))

jest.mock('@/lib/prisma', () => ({
  prisma: {
    developerProfile: {
      findUnique: (...args: unknown[]) => mockProfileFindUnique(...args),
    },
    developerDocument: {
      findFirst: (...args: unknown[]) => mockDocumentFindFirst(...args),
    },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
  },
}))

jest.mock('@/lib/s3', () => ({
  createSignedPutUrlForKey: (...args: unknown[]) => mockCreateSignedPutUrlForKey(...args),
  getS3ObjectMetadata: (...args: unknown[]) => mockGetS3ObjectMetadata(...args),
  s3DeleteObject: (...args: unknown[]) => mockS3DeleteObject(...args),
  extractS3KeyFromUrl: (...args: unknown[]) => mockExtractS3KeyFromUrl(...args),
}))

import { POST as presign } from '@/app/api/developer/documents/presign/route'
import { POST as saveDocument } from '@/app/api/developer/documents/route'

const userId = 'developer-1'
const uploadId = '11111111-1111-4111-8111-111111111111'
const key = `private/developer-documents/${userId}/RERA_CERTIFICATE/123-file.pdf`
const expiresAt = new Date(Date.now() + 600_000).toISOString()

function request(body: unknown) {
  return new Request('https://millionflats.test/api/developer/documents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as Request
}

describe('developer document upload', () => {
  beforeEach(() => {
    process.env.UPLOAD_PROOF_SECRET = 'test-upload-proof-secret'
    jest.clearAllMocks()
    mockGetServerSession.mockResolvedValue({ user: { id: userId, role: 'DEVELOPER' } })
    mockProfileFindUnique.mockResolvedValue({ id: 'profile-1', onboardingStatus: 'PROFILE_COMPLETED' })
    mockDocumentFindFirst.mockResolvedValue(null)
    mockCreateSignedPutUrlForKey.mockResolvedValue({
      uploadUrl: 'https://storage.test/upload',
      objectUrl: key,
      expiresIn: 300,
    })
    mockExtractS3KeyFromUrl.mockImplementation((value: string) => value)
    mockS3DeleteObject.mockResolvedValue({ success: true })
  })

  it('returns a server-signed proof for the exact upload context', async () => {
    const response = await presign(request({
      uploadId,
      documentType: 'RERA_CERTIFICATE',
      fileName: 'rera.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
    }))

    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json).toMatchObject({
      success: true,
      data: {
        uploadId,
        proof: expect.any(String),
        expiresAt: expect.any(String),
      },
    })
  })

  it('rejects and deletes an object whose metadata does not match', async () => {
    const proof = signUploadProof({
      uploadId,
      identityId: userId,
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
      documentType: 'RERA_CERTIFICATE',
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

  it('saves a developer document after exact metadata verification', async () => {
    const proof = signUploadProof({
      uploadId,
      identityId: userId,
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
      developerDocument: {
        create: mockDocumentCreate,
      },
      developerProfile: {
        update: mockProfileUpdate,
      },
    }))
    mockDocumentCreate.mockResolvedValue({ id: 'document-1' })
    mockProfileUpdate.mockResolvedValue({ id: 'profile-1' })

    const response = await saveDocument(request({
      uploadId,
      documentType: 'RERA_CERTIFICATE',
      fileUrl: key,
      s3Key: key,
      proof,
      expiresAt,
      mimeType: 'application/pdf',
      sizeBytes: 1024,
    }))

    expect(response.status).toBe(201)
    expect(mockDocumentCreate).toHaveBeenCalled()
    expect(mockProfileUpdate).toHaveBeenCalled()
  })

  it('cleans up the new object when the existing-record query fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const proof = signUploadProof({
      uploadId,
      identityId: userId,
      key,
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      expiresAt,
    })
    mockGetS3ObjectMetadata.mockResolvedValue({
      contentType: 'application/pdf',
      sizeBytes: 1024,
    })
    mockDocumentFindFirst.mockRejectedValue(new Error('database unavailable'))

    const response = await saveDocument(request({
      uploadId,
      documentType: 'RERA_CERTIFICATE',
      fileUrl: key,
      s3Key: key,
      proof,
      expiresAt,
      mimeType: 'application/pdf',
      sizeBytes: 1024,
    }))

    expect(response.status).toBe(500)
    expect(mockS3DeleteObject).toHaveBeenCalledWith(key)
  })
})
