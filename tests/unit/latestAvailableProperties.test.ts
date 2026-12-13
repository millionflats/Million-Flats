import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockFindMany = jest.fn() as jest.MockedFunction<(args?: unknown) => Promise<any[]>>

jest.mock('@/lib/prisma', () => ({
  prisma: { manualProperty: { findMany: mockFindMany } },
}))

jest.mock('@/lib/publicManualProperties', () => ({
  manualPropertyPublicWhere: () => ({ status: 'PUBLISHED', archivedAt: null }),
}))

import { getLatestAvailableProperties } from '@/lib/latestAvailableProperties'

describe('Latest Available property query', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockFindMany.mockResolvedValue([])
  })

  it('limits the feed to published records from the preceding 24 hours', async () => {
    const result = await getLatestAvailableProperties(99)
    const args = mockFindMany.mock.calls[0][0] as any
    const { gte, lte } = args.where.publishedAt

    expect(args.where).toMatchObject({
      status: 'PUBLISHED',
      archivedAt: null,
    })
    expect(lte.toISOString()).toBe(result.asOf)
    expect(lte.getTime() - gte.getTime()).toBe(24 * 60 * 60 * 1000)
    expect(args.orderBy).toEqual([{ publishedAt: 'desc' }, { id: 'asc' }])
    expect(args.take).toBe(12)
  })

  it('clamps a requested feed size to a positive maximum', async () => {
    await getLatestAvailableProperties(0)
    expect((mockFindMany.mock.calls[0][0] as any).take).toBe(1)
  })
})
