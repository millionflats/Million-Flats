import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockRequireAdminSession = jest.fn<(...args: any[]) => Promise<any>>()
const mockConsumeVideoRateLimit = jest.fn<(...args: any[]) => Promise<any>>()
const mockFindUnique = jest.fn<(...args: any[]) => Promise<any>>()
const mockCreate = jest.fn<(...args: any[]) => Promise<any>>()
const mockDeleteMany = jest.fn<(...args: any[]) => Promise<any>>()
const mockUploadToS3Key = jest.fn<(...args: any[]) => Promise<any>>()
const mockFinalizeAdminReel = jest.fn<(...args: any[]) => Promise<any>>()

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number; headers?: Record<string, string> }) => ({
      status: init?.status ?? 200,
      headers: new Headers(init?.headers),
      json: async () => body,
    }),
  },
}))

jest.mock('@/lib/adminAuth', () => ({
  requireAdminSession: (...args: unknown[]) => mockRequireAdminSession(...args),
}))

jest.mock('@/lib/prisma', () => ({
  prisma: {
    videoReel: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      create: (...args: unknown[]) => mockCreate(...args),
      deleteMany: (...args: unknown[]) => mockDeleteMany(...args),
    },
  },
}))

jest.mock('@/lib/s3', () => ({
  uploadToS3Key: (...args: unknown[]) => mockUploadToS3Key(...args),
}))

jest.mock('@/lib/videoReels/rateLimit', () => ({
  consumeVideoRateLimit: (...args: unknown[]) => mockConsumeVideoRateLimit(...args),
}))

jest.mock('@/lib/videoReels/adminFinalize', () => ({
  finalizeAdminReel: (...args: unknown[]) => mockFinalizeAdminReel(...args),
  VideoMediaError: class extends Error {},
}))

import { POST } from '@/app/api/admin/video-reels/uploads/server/route'

const uploadId = '11111111-1111-4111-8111-111111111111'
const key = `private/video-reels/admin-1/${uploadId}/media.mp4`

function request(file: File) {
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => new Uint8Array([1, 2, 3]).buffer,
  })
  return {
    formData: async () => ({
      get: (name: string) => {
        if (name === 'uploadId') return uploadId
        if (name === 'title') return 'Platform reel'
        if (name === 'caption') return 'A project walkthrough'
        if (name === 'file') return file
        return null
      },
    }),
  } as unknown as Request
}

describe('admin video server fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockRequireAdminSession.mockResolvedValue({ ok: true, userId: 'admin-1' })
    mockConsumeVideoRateLimit.mockResolvedValue({ allowed: true })
    mockFindUnique.mockResolvedValue(null)
    mockCreate.mockResolvedValue({
      id: uploadId,
      ownerUserId: 'admin-1',
      title: 'Platform reel',
      caption: 'A project walkthrough',
      mediaObjectKey: key,
      mediaMimeType: 'video/mp4',
      mediaSizeBytes: 3,
      mediaVerifiedAt: null,
      mediaDeletedAt: null,
      moderationStatus: 'DRAFT',
    })
    mockUploadToS3Key.mockResolvedValue({ key })
    mockFinalizeAdminReel.mockResolvedValue({
      ok: true,
      status: 'PENDING_REVIEW',
      durationMs: 15_000,
    })
  })

  it('uploads and finalizes a reel without signed browser upload', async () => {
    const response = await POST(request(new File(['abc'], 'reel.mp4', { type: 'video/mp4' })))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      success: true,
      reelId: uploadId,
      status: 'PENDING_REVIEW',
    })
    expect(mockUploadToS3Key).toHaveBeenCalledWith(expect.objectContaining({
      key,
      contentType: 'video/mp4',
    }))
    expect(mockFinalizeAdminReel).toHaveBeenCalledWith('admin-1', uploadId)
  })

  it('continues when rate limiting is unavailable', async () => {
    mockConsumeVideoRateLimit.mockRejectedValue(new Error('redis unavailable'))
    jest.spyOn(console, 'error').mockImplementation(() => {})

    const response = await POST(request(new File(['abc'], 'reel.mp4', { type: 'video/mp4' })))

    expect(response.status).toBe(200)
  })

  it('removes a newly created draft when server upload fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    mockUploadToS3Key.mockRejectedValue(new Error('storage unavailable'))
    mockDeleteMany.mockResolvedValue({ count: 1 })

    const response = await POST(request(new File(['abc'], 'reel.mp4', { type: 'video/mp4' })))

    expect(response.status).toBe(503)
    expect(mockDeleteMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: uploadId, ownerUserId: 'admin-1' }),
    }))
  })
})
