import { getLatestAvailableProperties } from '@/lib/latestAvailableProperties'
import LatestAvailableCarousel from '@/components/LatestAvailableCarousel'

export default async function LatestAvailable() {
  try {
    const { properties, asOf } = await getLatestAvailableProperties()
    if (properties.length === 0) return null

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

          <LatestAvailableCarousel properties={properties} initialNow={asOf} />
        </div>
      </section>
    )
  } catch (error) {
    console.error('Latest Available: failed to load properties', error)
    return null
  }
}
