import { formatCurrencyAmount } from '@/lib/country'

type LatestAvailablePriceInput = {
  countryCode: string | null
  currency: string | null
  price: number | null
}

export function formatLatestAvailablePrice({ countryCode, currency, price }: LatestAvailablePriceInput) {
  const normalizedCountry = String(countryCode || '').trim().toUpperCase()
  const normalizedCurrency = String(currency || '').trim().toUpperCase()
  const numericPrice = typeof price === 'number' ? price : Number(price)

  if (!Number.isFinite(numericPrice) || numericPrice <= 0) return 'Price on Request'
  if (normalizedCountry === 'INDIA' && normalizedCurrency !== 'INR') return 'Price on Request'
  if (normalizedCountry === 'UAE' && normalizedCurrency !== 'AED') return 'Price on Request'
  if (normalizedCountry !== 'INDIA' && normalizedCountry !== 'UAE') return 'Price on Request'

  return formatCurrencyAmount(normalizedCurrency, numericPrice)
}

export function formatLatestAvailableArea(area: number | null) {
  if (typeof area !== 'number' || !Number.isFinite(area) || area <= 0) return 'Not Available'
  return `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(area)} Sq. Ft.`
}

export function formatLatestAvailableCategory(category: string | null) {
  const normalized = String(category || '').trim().toUpperCase()
  if (normalized === 'RESIDENTIAL') return 'Residential'
  if (normalized === 'COMMERCIAL') return 'Commercial'
  if (normalized === 'LAND') return 'Plot / Land'
  return safeText(category) || 'Not Available'
}

export function formatLatestAvailableUnitType(propertyType: string | null) {
  return safeText(propertyType) || 'Not Available'
}

export function formatLatestAvailableFrequency(
  intent: 'SALE' | 'RENT' | null,
  paymentFrequency: string | null,
) {
  if (intent !== 'RENT') return null
  const normalized = String(paymentFrequency || '').trim().toUpperCase()
  if (normalized === 'MONTHLY') return 'Per Month'
  if (normalized === 'QUARTERLY') return 'Per Quarter'
  if (normalized === 'YEARLY') return 'Per Year'
  return null
}

function safeText(value: string | null) {
  const text = String(value || '').trim()
  return text || null
}
