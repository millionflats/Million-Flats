import {
  formatLatestAvailableArea,
  formatLatestAvailableCategory,
  formatLatestAvailableFrequency,
  formatLatestAvailablePrice,
  formatLatestAvailableLocation,
  formatLatestAvailableRelativeTime,
  formatLatestAvailableUnitType,
} from '@/lib/latestAvailableFormatting'
import { mapLatestAvailableProperty } from '@/lib/latestAvailableProperties'

describe('Latest Available formatting', () => {
  it('formats India and UAE prices from property metadata', () => {
    expect(formatLatestAvailablePrice({
      countryCode: 'INDIA',
      currency: 'INR',
      price: 8500000,
    })).toBe('₹85,00,000')

    expect(formatLatestAvailablePrice({
      countryCode: 'UAE',
      currency: 'AED',
      price: 950000,
    })).toContain('950,000')
  })

  it('does not assume currency for invalid or mismatched metadata', () => {
    expect(formatLatestAvailablePrice({
      countryCode: 'INDIA',
      currency: 'AED',
      price: 8500000,
    })).toBe('Price on Request')
    expect(formatLatestAvailablePrice({
      countryCode: null,
      currency: null,
      price: 8500000,
    })).toBe('Price on Request')
  })

  it('uses only valid carpet area values', () => {
    expect(formatLatestAvailableArea(1450)).toBe('1,450 Sq. Ft.')
    expect(formatLatestAvailableArea(null)).toBe('Not Available')
  })

  it('formats relative publication time through the 24-hour boundary', () => {
    const now = Date.parse('2026-12-13T12:00:00.000Z')
    const ago = (milliseconds: number) => new Date(now - milliseconds)

    expect(formatLatestAvailableRelativeTime(ago(30_000), now)).toBe('Posted just now')
    expect(formatLatestAvailableRelativeTime(ago(60_000), now)).toBe('Posted 1 min ago')
    expect(formatLatestAvailableRelativeTime(ago(5 * 60_000), now)).toBe('Posted 5 min ago')
    expect(formatLatestAvailableRelativeTime(ago(59 * 60_000), now)).toBe('Posted 59 min ago')
    expect(formatLatestAvailableRelativeTime(ago(60 * 60_000), now)).toBe('Posted 1 hour ago')
    expect(formatLatestAvailableRelativeTime(ago(12 * 60 * 60_000), now)).toBe('Posted 12 hours ago')
    expect(formatLatestAvailableRelativeTime(ago(23 * 60 * 60_000), now)).toBe('Posted 23 hours ago')
    expect(formatLatestAvailableRelativeTime(ago(24 * 60 * 60_000), now)).toBe('Posted 24 hours ago')
  })

  it('omits invalid, absent, future, and expired publication times', () => {
    const now = Date.parse('2026-12-13T12:00:00.000Z')

    expect(formatLatestAvailableRelativeTime(null, now)).toBeNull()
    expect(formatLatestAvailableRelativeTime('not-a-date', now)).toBeNull()
    expect(formatLatestAvailableRelativeTime(new Date(now + 1), now)).toBeNull()
    expect(formatLatestAvailableRelativeTime(new Date(now - 24 * 60 * 60_000 - 1), now)).toBeNull()
  })

  it('joins complete and partial locations without duplicate values', () => {
    expect(formatLatestAvailableLocation('Kalawad Road', 'Rajkot', 'Gujarat'))
      .toBe('Kalawad Road, Rajkot, Gujarat')
    expect(formatLatestAvailableLocation('Bodakdev', 'Ahmedabad', 'Gujarat'))
      .toBe('Bodakdev, Ahmedabad, Gujarat')
    expect(formatLatestAvailableLocation('Dubai Marina', 'Dubai', 'Dubai'))
      .toBe('Dubai Marina, Dubai')
    expect(formatLatestAvailableLocation(null, 'Rajkot', 'Gujarat')).toBe('Rajkot, Gujarat')
    expect(formatLatestAvailableLocation('Rajkot', 'rajkot', null)).toBe('Rajkot')
    expect(formatLatestAvailableLocation(null, null, null)).toBe('')
  })

  it('maps stored category and rental frequency values', () => {
    expect(formatLatestAvailableCategory('RESIDENTIAL')).toBe('Residential')
    expect(formatLatestAvailableCategory('LAND')).toBe('Plot / Land')
    expect(formatLatestAvailableUnitType(null)).toBe('Not Available')
    expect(formatLatestAvailableFrequency('RENT', 'MONTHLY')).toBe('Per Month')
    expect(formatLatestAvailableFrequency('RENT', 'YEARLY')).toBe('Per Year')
  })

  it('maps the authoritative property fields without replacing carpet area', () => {
    const property = mapLatestAvailableProperty({
      id: 'property-1',
      category: 'RESIDENTIAL',
      propertyType: 'Apartment',
      carpetArea: 1450,
      price: 8500000,
      currency: 'INR',
      intent: 'SALE',
      paymentFrequency: null,
      locality: 'Bodakdev',
      city: 'Ahmedabad',
      region: 'Gujarat',
      countryCode: 'INDIA',
      title: '3 BHK Apartment',
      bedrooms: 3,
      publishedAt: new Date('2026-12-13T11:00:00.000Z'),
    })

    expect(property).toMatchObject({
      id: 'property-1',
      category: 'RESIDENTIAL',
      propertyType: 'Apartment',
      carpetArea: 1450,
      price: 8500000,
      currency: 'INR',
      intent: 'SALE',
      locality: 'Bodakdev',
      city: 'Ahmedabad',
      region: 'Gujarat',
      countryCode: 'INDIA',
      location: 'Bodakdev, Ahmedabad, Gujarat',
      publishedAt: '2026-12-13T11:00:00.000Z',
    })
  })
})
