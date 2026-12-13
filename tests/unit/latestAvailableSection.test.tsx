import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { renderToStaticMarkup } from 'react-dom/server'

const mockGetLatestAvailableProperties = jest.fn()

jest.mock('@/lib/latestAvailableProperties', () => ({
  getLatestAvailableProperties: mockGetLatestAvailableProperties,
}))

import LatestAvailable from '@/components/LatestAvailable'

describe('Latest Available section', () => {
  afterEach(() => {
    jest.clearAllMocks()
    jest.restoreAllMocks()
  })

  it('keeps the section visible when there are no listings in the 24-hour feed', async () => {
    mockGetLatestAvailableProperties.mockResolvedValue({
      properties: [],
      asOf: '2026-12-14T00:00:00.000Z',
    })

    const markup = renderToStaticMarkup(await LatestAvailable())

    expect(markup).toContain('Latest Available')
    expect(markup).toContain('No properties were published in the last 24 hours.')
  })

  it('shows an unavailable state if loading the feed fails', async () => {
    mockGetLatestAvailableProperties.mockRejectedValue(new Error('database unavailable'))
    jest.spyOn(console, 'error').mockImplementation(() => undefined)

    const markup = renderToStaticMarkup(await LatestAvailable())

    expect(markup).toContain('Latest Available')
    expect(markup).toContain('Live inventory is temporarily unavailable.')
  })
})
