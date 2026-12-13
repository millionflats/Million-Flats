import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { manualPropertyPublicWhere } from '@/lib/publicManualProperties'
import { formatLatestAvailableLocation } from '@/lib/latestAvailableFormatting'

export const LATEST_AVAILABLE_LIMIT = 12

const latestAvailableSelect = {
  id: true,
  category: true,
  propertyType: true,
  carpetArea: true,
  price: true,
  currency: true,
  intent: true,
  paymentFrequency: true,
  locality: true,
  city: true,
  region: true,
  publishedAt: true,
  countryCode: true,
  title: true,
  bedrooms: true,
} satisfies Prisma.ManualPropertySelect

type LatestAvailableRow = Prisma.ManualPropertyGetPayload<{ select: typeof latestAvailableSelect }>

export type LatestAvailableProperty = {
  id: string
  category: string | null
  propertyType: string | null
  carpetArea: number | null
  price: number | null
  currency: 'INR' | 'AED' | null
  intent: 'SALE' | 'RENT' | null
  paymentFrequency: string | null
  locality: string | null
  city: string | null
  region: string | null
  countryCode: 'INDIA' | 'UAE' | null
  title: string
  bedrooms: number
  location: string
  publishedAt: string | null
}

function safeText(value: unknown) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text || null
}

function safePositiveNumber(value: unknown) {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

function normalizeCountryCode(value: unknown): LatestAvailableProperty['countryCode'] {
  const normalized = String(value || '').trim().toUpperCase()
  return normalized === 'INDIA' || normalized === 'UAE' ? normalized : null
}

function normalizeCurrency(value: unknown): LatestAvailableProperty['currency'] {
  const normalized = String(value || '').trim().toUpperCase()
  return normalized === 'INR' || normalized === 'AED' ? normalized : null
}

export function mapLatestAvailableProperty(row: LatestAvailableRow): LatestAvailableProperty {
  const locality = safeText(row.locality)
  const city = safeText(row.city)
  const region = safeText(row.region)
  const publishedAt = row.publishedAt instanceof Date && Number.isFinite(row.publishedAt.getTime())
    ? row.publishedAt.toISOString()
    : null

  return {
    id: String(row.id),
    category: safeText(row.category),
    propertyType: safeText(row.propertyType),
    carpetArea: safePositiveNumber(row.carpetArea),
    price: safePositiveNumber(row.price),
    currency: normalizeCurrency(row.currency),
    intent: row.intent === 'RENT' ? 'RENT' : row.intent === 'SALE' ? 'SALE' : null,
    paymentFrequency: safeText(row.paymentFrequency),
    locality,
    city,
    region,
    countryCode: normalizeCountryCode(row.countryCode),
    title: safeText(row.title) || 'Property inquiry',
    bedrooms: Number.isFinite(row.bedrooms) && row.bedrooms > 0 ? row.bedrooms : 0,
    location: formatLatestAvailableLocation(locality, city, region),
    publishedAt,
  }
}

export async function getLatestAvailableProperties(limit = LATEST_AVAILABLE_LIMIT) {
  const take = Math.min(LATEST_AVAILABLE_LIMIT, Math.max(1, Math.floor(limit)))
  const now = new Date()
  const publishedSince = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const rows = await prisma.manualProperty.findMany({
    where: {
      ...manualPropertyPublicWhere(),
      publishedAt: { gte: publishedSince, lte: now },
    },
    select: latestAvailableSelect,
    orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
    take,
  })

  return {
    properties: rows.map(mapLatestAvailableProperty),
    asOf: now.toISOString(),
  }
}
