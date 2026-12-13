'use client'

import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import PropertyInquiryButton from '@/components/PropertyInquiryButton'
import type { LatestAvailableProperty } from '@/lib/latestAvailableProperties'
import {
  formatLatestAvailableArea,
  formatLatestAvailableCategory,
  formatLatestAvailableFrequency,
  formatLatestAvailablePrice,
  formatLatestAvailableUnitType,
} from '@/lib/latestAvailableFormatting'

type DragState = {
  pointerId: number
  x: number
  scrollLeft: number
}

export default function LatestAvailableCarousel({
  properties,
}: {
  properties: LatestAvailableProperty[]
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const hoverRef = useRef(false)
  const dragRef = useRef<DragState | null>(null)
  const touchRef = useRef(false)
  const reducedMotionRef = useRef(false)
  const hiddenRef = useRef(false)
  const canAutoplayRef = useRef(false)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const updateOverflow = () => {
      canAutoplayRef.current =
        properties.length >= 4 && container.scrollWidth > container.clientWidth + 1
    }

    updateOverflow()

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateOverflow)
      observer.observe(container)
      return () => observer.disconnect()
    }

    window.addEventListener('resize', updateOverflow)
    return () => window.removeEventListener('resize', updateOverflow)
  }, [properties.length])

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    const updateReducedMotion = () => {
      reducedMotionRef.current = mediaQuery.matches
    }
    const updateVisibility = () => {
      hiddenRef.current = document.hidden
    }

    updateReducedMotion()
    updateVisibility()
    mediaQuery.addEventListener('change', updateReducedMotion)
    document.addEventListener('visibilitychange', updateVisibility)

    let frame = 0
    let previousTime = performance.now()

    const animate = (time: number) => {
      const elapsed = Math.min(time - previousTime, 32)
      previousTime = time
      const container = containerRef.current

      if (
        container &&
        canAutoplayRef.current &&
        !hoverRef.current &&
        !dragRef.current &&
        !touchRef.current &&
        !reducedMotionRef.current &&
        !hiddenRef.current
      ) {
        const maximumScroll = container.scrollWidth - container.clientWidth
        if (container.scrollLeft < maximumScroll - 1) {
          const speedPerFrame = 0.65
          const distance = speedPerFrame * (elapsed / (1000 / 60))
          container.scrollLeft = Math.min(maximumScroll, container.scrollLeft + distance)
        }
      }

      frame = window.requestAnimationFrame(animate)
    }

    frame = window.requestAnimationFrame(animate)

    return () => {
      window.cancelAnimationFrame(frame)
      mediaQuery.removeEventListener('change', updateReducedMotion)
      document.removeEventListener('visibilitychange', updateVisibility)
    }
  }, [])

  function endDrag(pointerId: number, event?: PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId !== pointerId) return
    dragRef.current = null
    touchRef.current = false

    const container = containerRef.current
    if (container && container.hasPointerCapture(pointerId)) {
      container.releasePointerCapture(pointerId)
    }
    event?.preventDefault()
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement
    if (target.closest('button, a, [role="button"]')) return
    if (event.pointerType === 'mouse' && event.button !== 0) return

    const container = containerRef.current
    if (!container) return

    dragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      scrollLeft: container.scrollLeft,
    }
    if (event.pointerType === 'touch') touchRef.current = true
    container.setPointerCapture(event.pointerId)
    if (event.pointerType === 'mouse') event.preventDefault()
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    const container = containerRef.current
    if (!drag || drag.pointerId !== event.pointerId || !container) return

    const distance = event.clientX - drag.x
    container.scrollLeft = drag.scrollLeft - distance
    event.preventDefault()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const container = containerRef.current
    if (!container) return

    const scrollAmount = Math.max(240, container.clientWidth * 0.72)
    let target: number | null = null

    if (event.key === 'ArrowLeft') target = container.scrollLeft - scrollAmount
    if (event.key === 'ArrowRight') target = container.scrollLeft + scrollAmount
    if (event.key === 'Home') target = 0
    if (event.key === 'End') target = container.scrollWidth - container.clientWidth
    if (target === null) return

    event.preventDefault()
    container.scrollTo({
      left: Math.max(0, target),
      behavior: reducedMotionRef.current ? 'auto' : 'smooth',
    })
  }

  return (
    <div
      ref={containerRef}
      role="region"
      aria-roledescription="carousel"
      aria-label="Latest available properties"
      tabIndex={0}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') hoverRef.current = true
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') hoverRef.current = false
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => endDrag(event.pointerId, event)}
      onPointerCancel={(event) => endDrag(event.pointerId)}
      onLostPointerCapture={(event) => {
        if (dragRef.current?.pointerId === event.pointerId) {
          dragRef.current = null
          touchRef.current = false
        }
      }}
      onKeyDown={handleKeyDown}
      className="flex cursor-grab snap-none gap-4 overflow-x-auto overscroll-x-contain pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden touch-pan-y focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-yellow focus-visible:ring-offset-2 focus-visible:ring-offset-[#0d1f38] active:cursor-grabbing"
    >
      {properties.map((property) => {
        const category = formatLatestAvailableCategory(property.category)
        const unitType = formatLatestAvailableUnitType(property.propertyType)
        const carpetArea = formatLatestAvailableArea(property.carpetArea)
        const price = formatLatestAvailablePrice({
          countryCode: property.countryCode,
          currency: property.currency,
          price: property.price,
        })
        const frequency = formatLatestAvailableFrequency(
          property.intent,
          property.paymentFrequency,
        )

        return (
          <article
            key={property.id}
            aria-label={`${property.title} property`}
            className="flex min-h-[450px] w-[82vw] max-w-[330px] shrink-0 flex-col rounded-2xl border border-white/15 bg-[#132a46] p-5 text-white shadow-[0_16px_40px_rgba(0,0,0,0.18)] sm:w-[330px]"
          >
            <dl className="grid gap-3 text-sm">
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
                  Property Type
                </dt>
                <dd className="mt-1 font-semibold text-white">{category}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
                  Unit Type
                </dt>
                <dd className="mt-1 font-semibold text-white">{unitType}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
                  Carpet Area
                </dt>
                <dd className="mt-1 text-white/90">{carpetArea}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
                  Price
                </dt>
                <dd className="mt-1 text-lg font-bold text-accent-yellow">{price}</dd>
                {frequency ? (
                  <dd className="mt-1 text-xs text-white/60">{frequency}</dd>
                ) : null}
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
                  Area
                </dt>
                <dd className="mt-1 text-white/90">{property.locality || 'Location Not Available'}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
                  City
                </dt>
                <dd className="mt-1 text-white/90">{property.city || 'City Not Available'}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
                  State / Emirate
                </dt>
                <dd className="mt-1 text-white/90">{property.region || 'State / Emirate Not Available'}</dd>
              </div>
            </dl>

            <div className="mt-auto pt-4">
              <PropertyInquiryButton
                property={{
                  id: property.id,
                  title: property.title,
                  location: property.location,
                  priceLabel: price,
                  propertyType: unitType,
                  bedrooms: property.bedrooms,
                }}
                country={property.countryCode}
                displayCurrency={property.currency}
                label="Contact"
                ariaLabel={`Contact about ${property.title}`}
                className="inline-flex h-11 w-full items-center justify-center rounded-lg bg-accent-yellow px-4 text-sm font-semibold text-[#0d1f38] transition hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              />
            </div>
          </article>
        )
      })}
    </div>
  )
}
