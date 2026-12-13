import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockRequireAgentDraftSession = jest.fn() as jest.MockedFunction<() => Promise<{ ok: boolean; agentId: string }>>
const mockGetFileMetadata = jest.fn() as jest.MockedFunction<(key: string) => Promise<{ sizeBytes: number; contentType: string }>>
const mockDeleteFromS3 = jest.fn() as jest.MockedFunction<(key: string) => Promise<void>>
const mockCreate = jest.fn() as jest.MockedFunction<(data: any) => Promise<{ id: string }>>
const mockFindMany = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any[]>>
const mockFindFirst = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any | null>>
const mockFindUnique = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any | null>>
const mockAggregate = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any>>
const mockUpsert = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any>>

jest.mock('next/server', () => {
  class MockNextResponse {
    public status: number
    public body: unknown

    constructor(body: unknown, init?: { status?: number }) {
      this.body = body
      this.status = init?.status ?? 200
    }

    static json(body: unknown, init?: { status?: number }) {
      return new MockNextResponse(body, init)
    }
  }

  return { NextResponse: MockNextResponse }
})

jest.mock('@/lib/agentAuth', () => ({
  requireAgentDraftSession: mockRequireAgentDraftSession,
}))

jest.mock('@/lib/prisma', () => ({
  prisma: {
    manualProperty: {
      findFirst: mockFindFirst,
    },
    manualPropertyMedia: {
      create: mockCreate,
      findMany: mockFindMany,
      findUnique: mockFindUnique,
      aggregate: mockAggregate,
      upsert: mockUpsert,
      deleteMany: jest.fn(),
    },
  },
}))

jest.mock('@/lib/s3', () => ({
  deleteFromS3: mockDeleteFromS3,
}))

jest.mock('@/lib/storage', () => ({
  getStorageProvider: () => ({ getFileMetadata: mockGetFileMetadata }),
}))

import { POST } from '@/app/api/manual-properties/upload/complete/route'

describe('upload lifecycle regression checks', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockRequireAgentDraftSession.mockResolvedValue({ ok: true, agentId: 'agent-1' })
    mockFindFirst.mockResolvedValue({ id: 'prop-1', status: 'DRAFT' })
    mockFindMany.mockResolvedValue([])
    mockCreate.mockResolvedValue({ id: 'media-1' } as any)
    mockFindUnique.mockResolvedValue(null)
    mockAggregate.mockResolvedValue({ _max: { position: 2 } })
    mockUpsert.mockResolvedValue({
      id: 'media-1',
      category: 'OTHER',
      url: 'https://cdn.example.com/image.jpg',
      altText: 'Image',
      position: 3,
      mimeType: 'image/jpeg',
      sizeBytes: 123,
      createdAt: new Date('2026-12-13T12:00:00.000Z'),
    })
    mockGetFileMetadata.mockResolvedValue({ sizeBytes: 123, contentType: 'image/jpeg' })
  })

  it('rejects upload completion when the object is missing from storage', async () => {
    const { StorageError } = await import('@/lib/storage/storage.errors')
    mockGetFileMetadata.mockRejectedValue(new StorageError('Storage object not found', 'NOT_FOUND'))

    const response = await POST(
      new Request('http://localhost/api/manual-properties/upload/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          propertyId: 'prop-1',
          category: 'COVER',
          url: 'https://cdn.example.com/image.jpg',
          s3Key: 'public/properties/prop-1/images/image.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 123,
          altText: 'Cover',
        }),
      })
    )

    expect(response.status).toBe(404)
    expect(mockCreate).not.toHaveBeenCalled()
    expect(mockUpsert).not.toHaveBeenCalled()
  })

  it('uses the upload ID to save metadata idempotently and returns the created record', async () => {
    const response = await POST(
      new Request('http://localhost/api/manual-properties/upload/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          propertyId: 'prop-1',
          category: 'OTHER',
          url: 'https://cdn.example.com/image.jpg',
          s3Key: 'public/properties/prop-1/images/image.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 123,
          altText: 'Image',
          uploadId: 'cfa713dc-2a83-4d6c-a842-9b7730d86a81',
        }),
      })
    )

    expect(response.status).toBe(200)
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        propertyId_uploadId: {
          propertyId: 'prop-1',
          uploadId: 'cfa713dc-2a83-4d6c-a842-9b7730d86a81',
        },
      },
    }))
    expect((response as any).body).toMatchObject({
      success: true,
      uploadedMedia: { id: 'media-1', category: 'OTHER' },
      media: [],
    })
  })
})
