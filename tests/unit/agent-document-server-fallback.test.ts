import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockRequireAgentProfileSession = jest.fn<(...args: any[]) => Promise<any>>()
const mockBuildAgentDocumentKey = jest.fn<(...args: any[]) => string>()
const mockUploadToS3Key = jest.fn<(...args: any[]) => Promise<any>>()
const mockDeleteFromS3 = jest.fn<(...args: any[]) => Promise<any>>()
const mockTransaction = jest.fn<(...args: any[]) => Promise<any>>()
const mockDocumentFindFirst = jest.fn<(...args: any[]) => Promise<any>>()
const mockDocumentCreate = jest.fn<(...args: any[]) => Promise<any>>()
const mockDocumentFindMany = jest.fn<(...args: any[]) => Promise<any>>()
const mockAgentUpdate = jest.fn<(...args: any[]) => Promise<any>>()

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
    $transaction: (...args: unknown[]) => mockTransaction(...args),
  },
}))

jest.mock('@/lib/s3', () => ({
  buildAgentDocumentKey: (...args: unknown[]) => mockBuildAgentDocumentKey(...args),
  uploadToS3Key: (...args: unknown[]) => mockUploadToS3Key(...args),
  deleteFromS3: (...args: unknown[]) => mockDeleteFromS3(...args),
}))

jest.mock('@/lib/assetUrl', () => ({
  buildAssetUrl: (value: string) => value,
}))

import { POST } from '@/app/api/agent/documents/upload/route'

const key = 'private/agents/agent-1/documents/GOVERNMENT_ID/123-file.pdf'

function request(file: File) {
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => new Uint8Array([1, 2, 3]).buffer,
  })
  return {
    formData: async () => ({
      get: (name: string) => name === 'documentType'
        ? 'GOVERNMENT_ID'
        : name === 'file'
          ? file
          : null,
    }),
  } as unknown as Request
}

describe('agent document server fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockRequireAgentProfileSession.mockResolvedValue({ ok: true, agentId: 'agent-1', role: 'AGENT' })
    mockBuildAgentDocumentKey.mockReturnValue(key)
    mockUploadToS3Key.mockResolvedValue({ key })
    mockDeleteFromS3.mockResolvedValue({ success: true })
  })

  it('uploads and saves a document when browser signed upload is unavailable', async () => {
    mockTransaction.mockImplementation(async (operation: (tx: unknown) => Promise<unknown>) => operation({
      agentDocument: {
        findFirst: mockDocumentFindFirst,
        create: mockDocumentCreate,
        findMany: mockDocumentFindMany,
      },
      agent: {
        update: mockAgentUpdate,
      },
    }))
    mockDocumentFindFirst.mockResolvedValue(null)
    mockDocumentCreate.mockResolvedValue({ id: 'document-1', fileUrl: key })
    mockDocumentFindMany.mockResolvedValue([{ type: 'GOVERNMENT_ID' }])
    mockAgentUpdate.mockResolvedValue({ id: 'agent-1' })

    const response = await POST(request(new File(['document'], 'identity.pdf', { type: 'application/pdf' })))

    expect(response.status).toBe(200)
    expect(mockUploadToS3Key).toHaveBeenCalledWith(expect.objectContaining({
      key,
      contentType: 'application/pdf',
    }))
    expect(mockDocumentCreate).toHaveBeenCalled()
  })

  it('deletes the newly uploaded object when database save fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    mockTransaction.mockRejectedValue(new Error('database unavailable'))

    const response = await POST(request(new File(['document'], 'identity.pdf', { type: 'application/pdf' })))

    expect(response.status).toBe(500)
    expect(mockDeleteFromS3).toHaveBeenCalledWith(key)
  })
})
