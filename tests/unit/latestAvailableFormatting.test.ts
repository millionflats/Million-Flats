import {
  formatLatestAvailableArea,
  formatLatestAvailableCategory,
  formatLatestAvailableFrequency,
  formatLatestAvailablePrice,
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
    })
  })
})
