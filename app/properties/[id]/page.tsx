import { notFound, redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { buildManualPropertyPath, parseManualPropertySlug } from '@/lib/manualPropertyRoutes'
import { manualPropertyPublicWhere } from '@/lib/publicManualProperties'

export default async function LegacyPropertyDetailPage({ params }: { params: { id: string } }) {
  const id = parseManualPropertySlug(String(params?.id || ''))
  if (!id) notFound()

  const property = await (prisma as any).manualProperty.findFirst({
    where: {
      id,
      ...manualPropertyPublicWhere(),
    },
    select: { id: true, title: true, intent: true },
  })

  if (!property) notFound()

  redirect(buildManualPropertyPath({ id: property.id, title: property.title, intent: property.intent }))
}
