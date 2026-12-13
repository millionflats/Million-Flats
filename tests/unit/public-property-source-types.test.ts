import {
  MANUAL_PROPERTY_PUBLIC_SOURCE_TYPES,
  manualPropertyPublicWhere,
} from '@/lib/publicManualProperties'

describe('public property source eligibility', () => {
  it('includes manual and legacy Reelly properties in public marketplace queries', () => {
    expect(MANUAL_PROPERTY_PUBLIC_SOURCE_TYPES).toEqual(['MANUAL', 'REELLY'])
    expect(manualPropertyPublicWhere()).toEqual({
      status: 'PUBLISHED',
      archivedAt: null,
      OR: [
        {
          sourceType: 'MANUAL',
          agent: {
            approved: true,
            user: { status: 'ACTIVE' },
          },
        },
        {
          sourceType: 'REELLY',
        },
      ],
    })
  })
})
