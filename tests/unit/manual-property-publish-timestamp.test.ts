import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockFindFirst = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any>>
const mockUpdate = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any>>
const mockModerationCreate = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any>>

jest.mock('@/lib/prisma', () => ({
  prisma: {
    manualProperty: {
      findFirst: mockFindFirst,
      update: mockUpdate,
    },
    manualPropertyModerationLog: {
      create: mockModerationCreate,
    },
  },
}))

jest.mock('@/lib/audit', () => ({
  writeAuditLog: jest.fn(),
}))

jest.mock('@/lib/publicationReadiness', () => ({
  checkManualPropertyPublishReadiness: jest.fn(() => ({ ok: true })),
}))

jest.mock('@/lib/manualPropertyRoutes', () => ({
  buildManualPropertyPath: jest.fn(() => null),
}))

import { applyManualPropertyAdminAction } from '@/lib/manualPropertyAdminLifecycle'

describe('manual property publication timestamp', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockFindFirst.mockResolvedValue({
      id: 'property-1',
      title: 'Test listing',
      intent: 'SALE',
      status: 'DRAFT',
      archivedAt: null,
      archivedBy: null,
      rejectionReason: null,
      countryIso2: 'IN',
      city: 'Rajkot',
    })
    mockUpdate.mockImplementation(async (args: any) => ({
      id: 'property-1',
      title: 'Test listing',
      intent: 'SALE',
      status: args.data.status,
      archivedAt: args.data.archivedAt ?? null,
      archivedBy: args.data.archivedBy ?? null,
      rejectionReason: args.data.rejectionReason ?? null,
    }))
    mockModerationCreate.mockResolvedValue({})
  })

  it('records the publication event atomically with the published status', async () => {
    const result = await applyManualPropertyAdminAction({
      propertyId: 'property-1',
      action: 'publish',
      actorUserId: 'admin-1',
    })
    const updateData = (mockUpdate.mock.calls[0][0] as any).data

    expect(result.ok).toBe(true)
    expect(updateData.status).toBe('PUBLISHED')
    expect(updateData.publishedAt).toBeInstanceOf(Date)
    expect(updateData.submittedAt).toBe(updateData.publishedAt)
  })
})
