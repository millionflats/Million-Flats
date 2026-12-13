import { getLatestAvailableProperties } from '@/lib/latestAvailableProperties'
import LatestAvailableCarousel from '@/components/LatestAvailableCarousel'

export default async function LatestAvailable() {
  let result: Awaited<ReturnType<typeof getLatestAvailableProperties>> | null = null

  try {
    result = await getLatestAvailableProperties()
  } catch (error) {
    console.error('Latest Available: failed to load properties', error)
  }

  return (
    <section
      aria-labelledby="latest-available-heading"
      className="overflow-hidden bg-[#0d1f38] py-10 sm:py-12"
    >
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
        <div className="mb-6 max-w-2xl">
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-accent-yellow">
            Live inventory
          </p>
          <h2
            id="latest-available-heading"
            className="mt-2 font-serif text-3xl font-bold tracking-tight text-white sm:text-4xl"
          >
            Latest Available
          </h2>
        </div>

        {result === null ? (
          <p role="status" className="text-sm text-white/75">
            Live inventory is temporarily unavailable.
          </p>
        ) : result.properties.length === 0 ? (
          <p role="status" className="text-sm text-white/75">
            No properties were published in the last 24 hours.
          </p>
        ) : (
          <LatestAvailableCarousel properties={result.properties} initialNow={result.asOf} />
        )}
      </div>
    </section>
  )
}
