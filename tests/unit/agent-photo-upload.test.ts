import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockRequireAgentProfileSession = jest.fn<(...args: any[]) => Promise<any>>()
const mockFindUnique = jest.fn<(...args: any[]) => Promise<any>>()
const mockAgentUpdate = jest.fn<(...args: any[]) => Promise<any>>()
const mockUploadToS3Key = jest.fn<(...args: any[]) => Promise<any>>()
const mockDeleteFromS3 = jest.fn<(...args: any[]) => Promise<any>>()
const mockBuildAgentProfileImageKey = jest.fn<(...args: any[]) => string>()
const mockExtractS3KeyFromUrl = jest.fn<(...args: any[]) => string | null>()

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
    agent: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      update: (...args: unknown[]) => mockAgentUpdate(...args),
    },
  },
}))

jest.mock('@/lib/s3', () => ({
  buildAgentProfileImageKey: (...args: unknown[]) => mockBuildAgentProfileImageKey(...args),
  deleteFromS3: (...args: unknown[]) => mockDeleteFromS3(...args),
  extractS3KeyFromUrl: (...args: unknown[]) => mockExtractS3KeyFromUrl(...args),
  uploadToS3Key: (...args: unknown[]) => mockUploadToS3Key(...args),
}))

jest.mock('@/lib/assetUrl', () => ({
  buildAssetUrl: (value: string) => value,
}))

import { POST } from '@/app/api/agent/upload-photo/route'

const key = 'public/agents/agent-1/profile-123.jpg'

function request(file: File) {
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => new Uint8Array([1, 2, 3]).buffer,
  })
  return {
    formData: async () => ({
      get: (name: string) => name === 'file' ? file : null,
    }),
  } as unknown as Request
}

describe('agent profile photo upload', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockRequireAgentProfileSession.mockResolvedValue({ ok: true, agentId: 'agent-1', role: 'AGENT' })
    mockFindUnique.mockResolvedValue({
      profileImageKey: null,
      profileImageUrl: null,
      profilePhoto: null,
    })
    mockBuildAgentProfileImageKey.mockReturnValue(key)
    mockUploadToS3Key.mockResolvedValue({ key })
    mockDeleteFromS3.mockResolvedValue({ success: true })
  })

  it('deletes the new object when database update fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    mockAgentUpdate.mockRejectedValue(new Error('database unavailable'))

    const response = await POST(request(new File(['photo'], 'profile.jpg', { type: 'image/jpeg' })))

    expect(response.status).toBe(500)
    expect(mockDeleteFromS3).toHaveBeenCalledWith(key)
  })

  it('updates the profile only after the storage upload succeeds', async () => {
    mockAgentUpdate.mockResolvedValue({
      id: 'agent-1',
      profilePhoto: key,
      profileImageUrl: key,
      profileImageKey: key,
      profileImageUpdatedAt: new Date(),
    })

    const response = await POST(request(new File(['photo'], 'profile.jpg', { type: 'image/jpeg' })))

    expect(response.status).toBe(200)
    expect(mockUploadToS3Key).toHaveBeenCalled()
    expect(mockAgentUpdate).toHaveBeenCalled()
  })
})
