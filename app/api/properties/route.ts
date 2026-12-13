import { NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { manualPropertyPublicWhere } from '@/lib/publicManualProperties'
import { buildManualPropertyPath } from '@/lib/manualPropertyRoutes'
import { buildManualPropertyCityFilter, resolveCitySearchScope } from '@/lib/citySearch'
import { isPrismaPoolTimeout } from '@/lib/prismaErrors'
import { prismaPoolTimeoutResponse } from '@/lib/api/prismaPoolTimeout'

type RateEntry = { count: number; resetAt: number }

const rate = new Map<string, RateEntry>()

function getClientIp(req: Request) {
  const xf = req.headers.get('x-forwarded-for')
  if (xf) return xf.split(',')[0]?.trim() || 'unknown'
  return 'unknown'
}

function rateLimit(ip: string) {
  const now = Date.now()
  const windowMs = 60 * 1000
  const max = 60

  const cur = rate.get(ip)
  if (!cur || cur.resetAt <= now) {
    rate.set(ip, { count: 1, resetAt: now + windowMs })
    return { ok: true }
  }

  if (cur.count >= max) {
    return { ok: false, retryAfterSeconds: Math.ceil((cur.resetAt - now) / 1000) }
  }

  cur.count += 1
  return { ok: true }
}

function normalizeListResponse(raw: unknown) {
  if (!raw || typeof raw !== 'object') return { items: [], raw }

  const anyRaw = raw as any
  const items =
    Array.isArray(anyRaw.items)
      ? anyRaw.items
      : Array.isArray(anyRaw.results)
        ? anyRaw.results
        : Array.isArray(anyRaw.data)
          ? anyRaw.data
          : Array.isArray(anyRaw)
            ? anyRaw
            : []

  return { items, raw }
}

const QuerySchema = z.object({
  purpose: z.enum(['rent', 'buy']).optional(),
  country: z.enum(['UAE', 'INDIA']).optional(),
  q: z.string().trim().max(120).optional(),
  city: z.string().trim().min(1).max(120).optional(),
  community: z.string().trim().min(1).max(120).optional(),
  locality: z.string().trim().min(1).max(120).optional(),
  propertyType: z.string().trim().min(1).max(80).optional(),
  bedrooms: z.coerce.number().int().min(0).max(50).optional(),
  bathrooms: z.coerce.number().int().min(0).max(50).optional(),
  minArea: z.coerce.number().finite().nonnegative().optional(),
  maxArea: z.coerce.number().finite().nonnegative().optional(),
  sortBy: z.enum(['recommended', 'newest', 'price-asc', 'price-desc', 'area-asc', 'area-desc']).optional(),
  constructionStatus: z.string().trim().min(1).max(80).optional(),
  furnishingStatus: z.string().trim().min(1).max(80).optional(),
  has3dTour: z.enum(['true', 'false']).optional(),
  minPrice: z.coerce.number().finite().nonnegative().optional(),
  maxPrice: z.coerce.number().finite().nonnegative().optional(),
  featured: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(250).optional(),
  page: z.coerce.number().int().min(1).optional(),
})

function safeString(v: unknown) {
  return typeof v === 'string' ? v : ''
}

function safeNumber(v: unknown) {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : 0
}

export async function GET(req: Request) {
  const ip = getClientIp(req)
  const rl = rateLimit(ip)
  if (!rl.ok) {
    return NextResponse.json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds ?? 60) } }
    )
  }

  try {
    const { searchParams } = new URL(req.url)

    const requestedCountry = (searchParams.get('country') || '').trim().toUpperCase()
    const normalizedCountry = requestedCountry === 'IN' ? 'INDIA'
      : requestedCountry === 'AE' ? 'UAE'
        : requestedCountry || (!searchParams.get('city') ? 'INDIA' : undefined)
    const parsed = QuerySchema.safeParse({
      purpose: (searchParams.get('purpose') || '').toLowerCase() || undefined,
      country: normalizedCountry,
      q: searchParams.get('q') || undefined,
      city: searchParams.get('city') || undefined,
      community: searchParams.get('community') || undefined,
      locality: searchParams.get('locality') || undefined,
      propertyType: searchParams.get('propertyType') || searchParams.get('type') || undefined,
      bedrooms: searchParams.get('bedrooms') || undefined,
      bathrooms: searchParams.get('bathrooms') || undefined,
      minArea: searchParams.get('minArea') || undefined,
      maxArea: searchParams.get('maxArea') || undefined,
      sortBy: searchParams.get('sortBy') || undefined,
      constructionStatus: searchParams.get('constructionStatus') || undefined,
      furnishingStatus: searchParams.get('furnishingStatus') || undefined,
      has3dTour: searchParams.get('has3dTour') || undefined,
      minPrice: searchParams.get('minPrice') || undefined,
      maxPrice: searchParams.get('maxPrice') || undefined,
      featured: (searchParams.get('featured') || '').trim() || undefined,
      limit: searchParams.get('limit') || undefined,
      page: searchParams.get('page') || undefined,
    })

    if (!parsed.success) {
      return NextResponse.json({ success: false, message: 'Invalid filters' }, { status: 400 })
    }

    const q = parsed.data
    if (q.minPrice !== undefined && q.maxPrice !== undefined && q.minPrice > q.maxPrice) {
      return NextResponse.json({ success: false, message: 'Minimum price cannot exceed maximum price' }, { status: 400 })
    }
    if (q.minArea !== undefined && q.maxArea !== undefined && q.minArea > q.maxArea) {
      return NextResponse.json({ success: false, message: 'Minimum area cannot exceed maximum area' }, { status: 400 })
    }

    let canonicalSearchCity = q.city || ''

    const where: any = manualPropertyPublicWhere()

    if (q.country) where.countryCode = q.country
    if (q.q) {
      where.OR = [
        { title: { contains: q.q, mode: 'insensitive' } },
        { developerName: { contains: q.q, mode: 'insensitive' } },
        { locality: { contains: q.q, mode: 'insensitive' } },
        { community: { contains: q.q, mode: 'insensitive' } },
        { city: { contains: q.q, mode: 'insensitive' } },
        { region: { contains: q.q, mode: 'insensitive' } },
        { address: { contains: q.q, mode: 'insensitive' } },
        { propertyType: { contains: q.q, mode: 'insensitive' } },
      ]
    }
    if (q.city) {
      const cityScope = await resolveCitySearchScope(q.city, q.country)
      canonicalSearchCity = cityScope.name || q.city
      const cityFilter = buildManualPropertyCityFilter(cityScope)
      if (cityFilter) where.AND = [...(where.AND || []), cityFilter]
    }
    if (q.community) where.community = { contains: q.community, mode: 'insensitive' }
    if (q.locality) where.locality = { contains: q.locality, mode: 'insensitive' }
    if (q.city && q.community) {
      const masterCommunity = await (prisma as any).community.findFirst({
        where: {
          name: { equals: q.community, mode: 'insensitive' },
          city: { name: { equals: canonicalSearchCity, mode: 'insensitive' } },
        },
        select: { id: true },
      })
      if (!masterCommunity) {
        return NextResponse.json({ success: false, message: 'Community does not belong to the selected city' }, { status: 400 })
      }
    }
    if (q.city && q.locality) {
      const validCityLocality = await (prisma as any).manualProperty.findFirst({
        where: {
          ...manualPropertyPublicWhere(),
          countryCode: q.country,
          city: { equals: canonicalSearchCity, mode: 'insensitive' },
          OR: [
            { locality: { equals: q.locality, mode: 'insensitive' } },
            { community: { equals: q.locality, mode: 'insensitive' } },
          ],
        },
        select: { id: true },
      })
      if (!validCityLocality) {
        return NextResponse.json({ success: false, message: 'Locality does not belong to the selected city' }, { status: 400 })
      }
    }
    if (q.propertyType) where.propertyType = { contains: q.propertyType, mode: 'insensitive' }
    if (q.purpose === 'rent') where.intent = 'RENT'
    if (q.purpose === 'buy') where.intent = 'SALE'

    if (q.featured === 'true') where.exclusiveDeal = true

    if (typeof q.minPrice === 'number' && Number.isFinite(q.minPrice)) {
      where.price = { ...(where.price || {}), gte: q.minPrice }
    }
    if (typeof q.maxPrice === 'number' && Number.isFinite(q.maxPrice)) {
      where.price = { ...(where.price || {}), lte: q.maxPrice }
    }
    if (typeof q.bedrooms === 'number') where.bedrooms = { gte: q.bedrooms }
    if (typeof q.bathrooms === 'number') where.bathrooms = { gte: q.bathrooms }
    if (typeof q.minArea === 'number') where.squareFeet = { ...(where.squareFeet || {}), gte: q.minArea }
    if (typeof q.maxArea === 'number') where.squareFeet = { ...(where.squareFeet || {}), lte: q.maxArea }
    if (q.constructionStatus) where.constructionStatus = q.constructionStatus
    if (q.furnishingStatus) where.furnishingStatus = { contains: q.furnishingStatus, mode: 'insensitive' }
    if (q.has3dTour === 'true') where.tour3dUrl = { not: null }

    const take = typeof q.limit === 'number' && Number.isFinite(q.limit) ? Math.min(q.limit, 250) : 24
    const page = typeof q.page === 'number' && Number.isFinite(q.page) ? Math.max(1, q.page) : 1
    const skip = (page - 1) * take

    const sortBy = q.sortBy || 'recommended'
    const orderBy = sortBy === 'price-asc'
      ? [{ price: 'asc' as const }, { id: 'asc' as const }]
      : sortBy === 'price-desc'
        ? [{ price: 'desc' as const }, { id: 'asc' as const }]
        : sortBy === 'area-asc'
          ? [{ squareFeet: 'asc' as const }, { id: 'asc' as const }]
          : sortBy === 'area-desc'
            ? [{ squareFeet: 'desc' as const }, { id: 'asc' as const }]
            : sortBy === 'newest'
              ? [{ createdAt: 'desc' as const }, { id: 'asc' as const }]
              : [{ exclusiveDeal: 'desc' as const }, { updatedAt: 'desc' as const }, { id: 'asc' as const }]

    const [totalCount, rows] = await Promise.all([
      (prisma as any).manualProperty.count({ where }),
      (prisma as any).manualProperty.findMany({
        where,
        orderBy,
        include: { media: true, agent: { include: { user: true } } },
        skip,
        take,
      }),
    ])

    if (q.q) {
      const needle = q.q.toLowerCase().replace(/\s+/g, ' ').trim()
      const score = (property: any) => {
        const fields = [
          [property.title, 100],
          [property.developerName, 55],
          [property.projectName, 50],
          [property.locality, 40],
          [property.community, 35],
          [property.city, 30],
          [property.region, 25],
          [property.countryCode, 20],
          [property.address, 15],
          [property.propertyType, 10],
        ] as const
        return fields.reduce((total, [value, weight]) => {
          const normalized = String(value || '').toLowerCase().replace(/\s+/g, ' ').trim()
          if (!normalized) return total
          if (normalized === needle) return total + weight + 30
          if (normalized.startsWith(needle)) return total + weight + 20
          if (normalized.includes(needle)) return total + weight
          return total
        }, 0)
      }
      rows.sort((a: any, b: any) => score(b) - score(a) || String(a.id).localeCompare(String(b.id)))
    }

    const items = (rows as any[]).map((p) => {
      const images: string[] = Array.isArray(p?.media)
        ? p.media
            .filter((m: any) => {
              const cat = safeString(m?.category)
              return cat !== 'BROCHURE' && cat !== 'VIDEO'
            })
            .map((m: any) => safeString(m?.url))
            .filter(Boolean)
        : []

      const agentUser = p?.agent?.user

      return {
        id: String(p.id),
        href: buildManualPropertyPath({ id: p.id, title: p.title, intent: p.intent }),
        title: safeString(p.title) || 'Agent Listing',
        price: typeof p.price === 'number' ? p.price : safeNumber(p.price),
        currency: safeString(p.currency) || 'AED',
        country: p.countryCode === 'INDIA' ? 'INDIA' : 'UAE',
        city: safeString(p.city),
        community: safeString(p.community),
        propertyType: safeString(p.propertyType) || 'Property',
        intent: p.intent === 'RENT' ? 'RENT' : 'BUY',
        constructionStatus: safeString(p.constructionStatus),
        status: safeString(p.status),
        bedrooms: typeof p.bedrooms === 'number' ? p.bedrooms : safeNumber(p.bedrooms),
        bathrooms: typeof p.bathrooms === 'number' ? p.bathrooms : safeNumber(p.bathrooms),
        squareFeet: typeof p.squareFeet === 'number' ? p.squareFeet : safeNumber(p.squareFeet),
        images,
        featured: Boolean(p.exclusiveDeal),
        sourceType: safeString(p.sourceType) || 'MANUAL',
        agent: agentUser
          ? {
              id: safeString(p.agentId),
              name: safeString(agentUser?.name),
              email: safeString(agentUser?.email),
              phone: safeString(agentUser?.phone),
              avatar: safeString(agentUser?.image),
            }
          : undefined,
      }
    })

    return NextResponse.json({ success: true, items, totalCount, page, limit: take, totalPages: Math.ceil(totalCount / take) })
  } catch (e) {
    console.error('Properties feed: failed', e)
    if (isPrismaPoolTimeout(e)) {
      return prismaPoolTimeoutResponse('Property search is temporarily busy. Please retry shortly.')
    }
    return NextResponse.json({ success: false, message: 'Unable to load properties. Please try again later.' }, { status: 500 })
  }
}
