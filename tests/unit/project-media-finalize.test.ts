import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockRequireAdminSession = jest.fn() as jest.MockedFunction<() => Promise<{ ok: boolean; userId: string }>>
const mockGetFileMetadata = jest.fn() as jest.MockedFunction<(key: string) => Promise<any>>
const mockProjectFindUnique = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any>>
const mockProjectMediaFindUnique = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any>>
const mockProjectMediaFindFirst = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any>>
const mockProjectMediaUpsert = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any>>
const mockProjectUpdate = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any>>
const mockValidateStoredMediaSignature = jest.fn() as jest.MockedFunction<
  (key: string, contentType: string) => Promise<{ ok: boolean; error?: string }>
>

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

jest.mock('@/lib/adminAuth', () => ({
  requireAdminSession: mockRequireAdminSession,
}))

jest.mock('@/lib/prisma', () => ({
  prisma: {
    project: {
      findUnique: mockProjectFindUnique,
      update: mockProjectUpdate,
    },
    projectMedia: {
      findUnique: mockProjectMediaFindUnique,
      findFirst: mockProjectMediaFindFirst,
      upsert: mockProjectMediaUpsert,
    },
  },
}))

jest.mock('@/lib/storage', () => ({
  getStorageProvider: () => ({ getFileMetadata: mockGetFileMetadata }),
}))

jest.mock('@/lib/media/validateMedia', () => ({
  validateStoredMediaSignature: mockValidateStoredMediaSignature,
}))

jest.mock('@/lib/s3', () => ({
  buildCdnAssetUrl: jest.fn(({ key }: { key: string }) => `https://cdn.example.com/${key}`),
}))

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
}))

import { POST } from '@/app/api/admin/projects/[id]/media/finalize/route'
import { StorageError } from '@/lib/storage/storage.errors'

const upload = {
  s3Key: 'public/projects/developer-slug/project-slug/hero/cfa713dc-2a83-4d6c-a842-9b7730d86a81-hero.jpg',
  fileName: 'hero.jpg',
  fileSizeBytes: 123,
  contentType: 'image/jpeg',
  category: 'hero',
  uploadId: 'cfa713dc-2a83-4d6c-a842-9b7730d86a81',
}

function request(body: Record<string, unknown>) {
  return new Request('http://localhost/api/admin/projects/project-1/media/finalize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('project media finalization', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockRequireAdminSession.mockResolvedValue({ ok: true, userId: 'admin-1' })
    mockGetFileMetadata.mockResolvedValue({
      sizeBytes: 123,
      contentType: 'image/jpeg',
      crc32c: null,
      md5Hash: null,
      etag: null,
      metadata: {},
    })
    mockValidateStoredMediaSignature.mockResolvedValue({ ok: true })
    mockProjectFindUnique.mockResolvedValue({ id: 'project-1', slug: 'project-slug' })
    mockProjectMediaFindUnique.mockResolvedValue(null)
    mockProjectMediaFindFirst.mockResolvedValue(null)
    mockProjectMediaUpsert.mockResolvedValue({
      id: 'media-1',
      mediaUrl: upload.s3Key,
      category: 'HERO',
      label: 'hero.jpg',
      sortOrder: 0,
      fileName: 'hero.jpg',
      mimeType: 'image/jpeg',
      fileSize: 123,
    })
    mockProjectUpdate.mockResolvedValue({})
  })

  it('records media only after confirming the stored object and its type/size', async () => {
    const response = await POST(request(upload) as any, { params: { id: 'project-1' } })

    expect(response.status).toBe(200)
    expect(mockGetFileMetadata).toHaveBeenCalledWith(upload.s3Key)
    expect(mockProjectMediaUpsert).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        projectId_uploadId: {
          projectId: 'project-1',
          uploadId: upload.uploadId,
        },
      },
    }))
    expect((response as any).body).toMatchObject({
      success: true,
      media: { id: 'media-1', category: 'HERO' },
    })
  })

  it('returns a retryable missing-object result without creating metadata', async () => {
    mockGetFileMetadata.mockRejectedValue(new StorageError('Storage object not found', 'NOT_FOUND'))

    const response = await POST(request(upload) as any, { params: { id: 'project-1' } })

    expect(response.status).toBe(404)
    expect((response as any).body).toMatchObject({ code: 'STORAGE_OBJECT_NOT_FOUND' })
    expect(mockProjectMediaUpsert).not.toHaveBeenCalled()
  })

  it('rejects conflicting reuse of an upload ID', async () => {
    mockProjectMediaFindUnique.mockResolvedValue({
      s3Key: 'public/projects/developer-slug/project-slug/hero/previous.jpg',
      fileName: upload.fileName,
      fileSize: upload.fileSizeBytes,
      mimeType: upload.contentType,
      category: 'HERO',
    })

    const response = await POST(request(upload) as any, { params: { id: 'project-1' } })

    expect(response.status).toBe(409)
    expect((response as any).body).toMatchObject({ code: 'UPLOAD_ID_CONFLICT' })
    expect(mockProjectMediaUpsert).not.toHaveBeenCalled()
  })
})
