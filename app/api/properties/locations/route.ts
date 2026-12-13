import { NextResponse } from 'next/server'
import { unstable_cache } from 'next/cache'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { isPrismaPoolTimeout } from '@/lib/prismaErrors'
import { prismaPoolTimeoutResponse } from '@/lib/api/prismaPoolTimeout'
import { manualPropertyPublicWhere } from '@/lib/publicManualProperties'
import { getCityOptions, normalizeCanonicalCity, normalizeCountryCode, normalizeText } from '@/lib/propertyCanonical'

export const dynamic = 'force-dynamic'
const LOCATION_OPTIONS_CACHE_SECONDS = 300

const getCanonicalCityRows = unstable_cache(
  async (countryCode: 'UAE' | 'INDIA') => (prisma as any).city.findMany({
    where: { countryCode },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  }),
  ['public-property-location-cities-v1'],
  { revalidate: LOCATION_OPTIONS_CACHE_SECONDS },
)

const getCanonicalCommunityRows = unstable_cache(
  async (countryCode: 'UAE' | 'INDIA', cityId: string | null) => (prisma as any).community.findMany({
    where: cityId ? { cityId } : { city: { countryCode } },
    select: { name: true, city: { select: { name: true } } },
    orderBy: { name: 'asc' },
  }),
  ['public-property-location-communities-v1'],
  { revalidate: LOCATION_OPTIONS_CACHE_SECONDS },
)

const QuerySchema = z.object({
  country: z.enum(['UAE', 'INDIA']),
  city: z.string().trim().max(120).optional(),
})

function uniqueSorted(values: unknown[]) {
  return Array.from(new Set(values.map((value) => String(value || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b))
}

function canonicalCityNames(country: 'UAE' | 'INDIA', values: unknown[]) {
  const countryCode = normalizeCountryCode(country)
  const names = new Map<string, string>()

  for (const value of values) {
    const canonical = normalizeCanonicalCity(countryCode, String(value || ''))
    const key = normalizeText(canonical).toLowerCase()
    if (key && !names.has(key)) names.set(key, canonical)
  }

  return Array.from(names.values()).sort((a, b) => a.localeCompare(b))
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url)
    const countryParam = (url.searchParams.get('country') || '').trim()
    const normalizedCountry = normalizeCountryCode(countryParam) === 'AE' ? 'UAE' : 'INDIA'
    const parsed = QuerySchema.safeParse({
      country: normalizedCountry,
      city: url.searchParams.get('city') || undefined,
    })

    if (!parsed.success) return NextResponse.json({ success: false, message: 'Invalid location filters' }, { status: 400 })

    const { country, city } = parsed.data
    const propertyWhere: any = {
      ...manualPropertyPublicWhere(),
      countryCode: country,
    }
    if (city) propertyWhere.city = { equals: city, mode: 'insensitive' }

    const rows = city ? await (prisma as any).manualProperty.findMany({
      where: propertyWhere,
      select: { region: true, city: true, locality: true, community: true },
      distinct: ['region', 'city', 'locality', 'community'],
    }) : []

    const localities = uniqueSorted(rows.flatMap((row: any) => [row.locality, row.community]))

    const canonicalCountry = normalizeCountryCode(country)
    const canonicalCountryCode = canonicalCountry === 'AE' ? 'UAE' : 'INDIA'
    const canonicalCityRows = await getCanonicalCityRows(canonicalCountryCode)

    const cityNames = [
      ...canonicalCityRows.map((row: any) => row.name),
      ...getCityOptions(canonicalCountry).map((row) => row.name),
    ]
    const cities = canonicalCityNames(country, cityNames)

    const selectedCanonicalName = city ? normalizeCanonicalCity(canonicalCountry, city) : ''
    const selectedCanonicalCity = selectedCanonicalName
      ? canonicalCityRows.find((row: any) => normalizeText(row.name).toLowerCase() === normalizeText(selectedCanonicalName).toLowerCase())
      : null
    const canonicalCommunityRows = await getCanonicalCommunityRows(
      canonicalCountryCode,
      selectedCanonicalCity?.id || null,
    )

    const fallbackCities = uniqueSorted([
      ...cities,
    ])
    const fallbackLocalities = uniqueSorted([
      ...localities,
      ...canonicalCommunityRows
        .filter((row: any) => !city || normalizeText(row.city?.name).toLowerCase() === normalizeText(selectedCanonicalName).toLowerCase())
        .map((row: any) => row.name),
    ])

    return NextResponse.json({
      success: true,
      country,
      cities: fallbackCities,
      localities: fallbackLocalities,
      hasOptions: fallbackCities.length > 0 || fallbackLocalities.length > 0,
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('Property locations: failed', error)
    if (isPrismaPoolTimeout(error)) {
      return prismaPoolTimeoutResponse('Location options are temporarily unavailable. Please retry shortly.')
    }
    return NextResponse.json({ success: false, message: 'Unable to load locations' }, { status: 500 })
  }
}
