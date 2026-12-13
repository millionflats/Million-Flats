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

export function formatLatestAvailableLocation(
  locality: string | null,
  city: string | null,
  region: string | null,
) {
  const seen = new Set<string>()
  return [locality, city, region]
    .map((value) => safeText(value))
    .filter((value): value is string => {
      if (!value) return false
      const normalized = value.toLocaleLowerCase()
      if (seen.has(normalized)) return false
      seen.add(normalized)
      return true
    })
    .join(', ')
}

export function formatLatestAvailableRelativeTime(publishedAt: string | Date | null, now: number | Date) {
  if (!publishedAt) return null

  const publishedTime = publishedAt instanceof Date
    ? publishedAt.getTime()
    : Date.parse(publishedAt)
  const currentTime = now instanceof Date ? now.getTime() : now

  if (!Number.isFinite(publishedTime) || !Number.isFinite(currentTime)) return null

  const elapsed = currentTime - publishedTime
  const maxAge = 24 * 60 * 60 * 1000
  if (elapsed < 0 || elapsed > maxAge) return null
  if (elapsed < 60 * 1000) return 'Posted just now'

  const minutes = Math.floor(elapsed / (60 * 1000))
  if (minutes < 60) return `Posted ${minutes} min ago`

  const hours = Math.floor(elapsed / (60 * 60 * 1000))
  return `Posted ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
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
