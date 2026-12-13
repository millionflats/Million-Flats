'use client'

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type WheelEvent,
} from 'react'
import PropertyInquiryButton from '@/components/PropertyInquiryButton'
import type { LatestAvailableProperty } from '@/lib/latestAvailableProperties'
import {
  getLatestAvailableEndOffset,
  normalizeLatestAvailableScrollLeft,
  shouldLoopLatestAvailableCarousel,
} from '@/lib/latestAvailableCarousel'
import {
  formatLatestAvailableArea,
  formatLatestAvailableCategory,
  formatLatestAvailableFrequency,
  formatLatestAvailablePrice,
  formatLatestAvailableRelativeTime,
  formatLatestAvailableUnitType,
} from '@/lib/latestAvailableFormatting'

type DragState = {
  pointerId: number
  x: number
  scrollLeft: number
}

function PropertyCard({
  property,
  postedLabel,
  isClone = false,
}: {
  property: LatestAvailableProperty
  postedLabel: string
  isClone?: boolean
}) {
  const category = formatLatestAvailableCategory(property.category)
  const unitType = formatLatestAvailableUnitType(property.propertyType)
  const carpetArea = formatLatestAvailableArea(property.carpetArea)
  const price = formatLatestAvailablePrice({
    countryCode: property.countryCode,
    currency: property.currency,
    price: property.price,
  })
  const frequency = formatLatestAvailableFrequency(property.intent, property.paymentFrequency)
  const location = property.location || 'Location Not Available'

  return (
    <article
      aria-hidden={isClone || undefined}
      aria-label={isClone ? undefined : `${property.title} property`}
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
          {frequency ? <dd className="mt-1 text-xs text-white/60">{frequency}</dd> : null}
        </div>
        <div className="min-w-0">
          <dt className="sr-only">Location</dt>
          <dd
            aria-label={`Location: ${location}`}
            className="truncate text-sm text-white/90"
            title={location}
          >
            {location}
          </dd>
        </div>
        <div>
          <dt className="sr-only">Publication time</dt>
          <dd className="text-xs text-white/55">{postedLabel}</dd>
        </div>
      </dl>

      <div className="mt-auto pt-4">
        {!isClone ? (
          <PropertyInquiryButton
            property={{
              id: property.id,
              title: property.title,
              location,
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
        ) : null}
      </div>
    </article>
  )
}

export default function LatestAvailableCarousel({
  properties,
  initialNow,
  speedPxPerSecond = 40,
}: {
  properties: LatestAvailableProperty[]
  initialNow: string
  speedPxPerSecond?: number
}) {
  const parsedInitialNow = Date.parse(initialNow)
  const [now, setNow] = useState(
    Number.isFinite(parsedInitialNow) ? parsedInitialNow : Date.now(),
  )
  const [loopEnabled, setLoopEnabled] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const originalTrackRef = useRef<HTMLDivElement>(null)
  const originalWidthRef = useRef(0)
  const hoverRef = useRef(false)
  const dragRef = useRef<DragState | null>(null)
  const touchRef = useRef(false)
  const focusWithinRef = useRef(false)
  const scrollInteractionRef = useRef(false)
  const reducedMotionRef = useRef(false)
  const hiddenRef = useRef(false)
  const canAutoplayRef = useRef(false)
  const loopEnabledRef = useRef(false)
  const animationFrameRef = useRef(0)
  const scrollInteractionTimerRef = useRef<number | null>(null)
  const startAnimationRef = useRef<() => void>(() => undefined)
  const stopAnimationRef = useRef<() => void>(() => undefined)

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const visibleProperties = properties.filter(
    (property) => formatLatestAvailableRelativeTime(property.publishedAt, now) !== null,
  )
  const propertyCount = visibleProperties.length

  useEffect(() => {
    const container = containerRef.current
    const originalTrack = originalTrackRef.current
    if (!container || !originalTrack) return

    const updateOverflow = () => {
      const sequenceWidth = originalTrack.scrollWidth
      const shouldLoop = shouldLoopLatestAvailableCarousel(
        propertyCount,
        sequenceWidth,
        container.clientWidth,
      )

      originalWidthRef.current = sequenceWidth
      loopEnabledRef.current = shouldLoop
      canAutoplayRef.current = shouldLoop
      setLoopEnabled((current) => current === shouldLoop ? current : shouldLoop)
      if (!shouldLoop && container.scrollLeft > 0) container.scrollLeft = 0
      startAnimationRef.current()
    }

    updateOverflow()

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateOverflow)
      observer.observe(container)
      observer.observe(originalTrack)
      return () => observer.disconnect()
    }

    window.addEventListener('resize', updateOverflow)
    return () => window.removeEventListener('resize', updateOverflow)
  }, [propertyCount])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const reducedMotionQuery = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null
    let frame = 0
    let previousTime: number | null = null

    const canAnimate = () => Boolean(
      containerRef.current
      && canAutoplayRef.current
      && loopEnabledRef.current
      && !hoverRef.current
      && !dragRef.current
      && !touchRef.current
      && !focusWithinRef.current
      && !scrollInteractionRef.current
      && !reducedMotionRef.current
      && !hiddenRef.current,
    )

    const stop = () => {
      if (frame) window.cancelAnimationFrame(frame)
      frame = 0
      previousTime = null
    }

    const animate = (time: number) => {
      frame = 0
      if (!canAnimate()) return

      if (previousTime !== null) {
        const elapsed = Math.min(time - previousTime, 32)
        const scrollContainer = containerRef.current
        if (scrollContainer && elapsed > 0) {
          scrollContainer.scrollLeft += Math.max(0, speedPxPerSecond) * elapsed / 1000
        }
      }

      previousTime = time
      frame = window.requestAnimationFrame(animate)
    }

    const start = () => {
      if (!frame && canAnimate()) {
        previousTime = null
        frame = window.requestAnimationFrame(animate)
      }
    }

    const updateReducedMotion = () => {
      reducedMotionRef.current = Boolean(reducedMotionQuery?.matches)
      if (reducedMotionRef.current) stop()
      else start()
    }
    const updateVisibility = () => {
      hiddenRef.current = document.hidden
      if (hiddenRef.current) stop()
      else start()
    }

    startAnimationRef.current = start
    stopAnimationRef.current = stop
    updateReducedMotion()
    updateVisibility()
    reducedMotionQuery?.addEventListener('change', updateReducedMotion)
    document.addEventListener('visibilitychange', updateVisibility)
    start()

    return () => {
      stop()
      startAnimationRef.current = () => undefined
      stopAnimationRef.current = () => undefined
      reducedMotionQuery?.removeEventListener('change', updateReducedMotion)
      document.removeEventListener('visibilitychange', updateVisibility)
    }
  }, [speedPxPerSecond])

  useEffect(() => () => {
    if (scrollInteractionTimerRef.current !== null) {
      window.clearTimeout(scrollInteractionTimerRef.current)
    }
  }, [])

  function pauseForManualScroll(duration = 900) {
    scrollInteractionRef.current = true
    stopAnimationRef.current()
    if (scrollInteractionTimerRef.current !== null) {
      window.clearTimeout(scrollInteractionTimerRef.current)
    }
    scrollInteractionTimerRef.current = window.setTimeout(() => {
      scrollInteractionRef.current = false
      startAnimationRef.current()
    }, duration)
  }

  function handleScroll() {
    const container = containerRef.current
    const sequenceWidth = originalWidthRef.current
    if (!container || !loopEnabledRef.current || sequenceWidth <= 0) return

    const normalized = normalizeLatestAvailableScrollLeft(container.scrollLeft, sequenceWidth)
    if (normalized !== container.scrollLeft) container.scrollLeft = normalized
  }

  function endDrag(pointerId: number, event?: PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId !== pointerId) return
    dragRef.current = null
    touchRef.current = false

    const container = containerRef.current
    if (container && container.hasPointerCapture(pointerId)) {
      container.releasePointerCapture(pointerId)
    }
    pauseForManualScroll()
    event?.preventDefault()
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    const target = event.target
    if (target instanceof Element && target.closest('button, a, input, [role="button"]')) {
      pauseForManualScroll()
      return
    }
    if (event.pointerType === 'mouse' && event.button !== 0) return

    const container = containerRef.current
    if (!container) return

    stopAnimationRef.current()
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

    container.scrollLeft = drag.scrollLeft - (event.clientX - drag.x)
    event.preventDefault()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const container = containerRef.current
    if (!container) return

    const endOffset = getLatestAvailableEndOffset(
      originalWidthRef.current || container.scrollWidth,
      container.clientWidth,
    )
    const scrollAmount = Math.max(240, container.clientWidth * 0.72)
    let target: number | null = null

    if (event.key === 'ArrowLeft') target = container.scrollLeft - scrollAmount
    if (event.key === 'ArrowRight') target = container.scrollLeft + scrollAmount
    if (event.key === 'Home') target = 0
    if (event.key === 'End') target = endOffset
    if (target === null) return

    event.preventDefault()
    pauseForManualScroll()
    container.scrollTo({
      left: Math.max(0, Math.min(endOffset, target)),
      behavior: reducedMotionRef.current ? 'auto' : 'smooth',
    })
  }

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    if (Math.abs(event.deltaX) > 0 || event.shiftKey) pauseForManualScroll()
  }

  if (propertyCount === 0) return null

  const cardNodes = (isClone: boolean) => visibleProperties.map((property) => {
    const postedLabel = formatLatestAvailableRelativeTime(property.publishedAt, now)
    if (!postedLabel) return null
    return (
      <PropertyCard
        key={isClone ? `clone:${property.id}` : property.id}
        property={property}
        postedLabel={postedLabel}
        isClone={isClone}
      />
    )
  })

  return (
    <div
      ref={containerRef}
      role="region"
      aria-roledescription="carousel"
      aria-label="Latest available properties"
      tabIndex={0}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') {
          hoverRef.current = true
          stopAnimationRef.current()
        }
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') {
          hoverRef.current = false
          startAnimationRef.current()
        }
      }}
      onFocusCapture={() => {
        focusWithinRef.current = true
        stopAnimationRef.current()
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          focusWithinRef.current = false
          startAnimationRef.current()
        }
      }}
      onWheel={handleWheel}
      onScroll={handleScroll}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => endDrag(event.pointerId, event)}
      onPointerCancel={(event) => endDrag(event.pointerId)}
      onLostPointerCapture={(event) => {
        if (dragRef.current?.pointerId === event.pointerId) {
          dragRef.current = null
          touchRef.current = false
          pauseForManualScroll()
        }
      }}
      onKeyDown={handleKeyDown}
      className="flex cursor-grab snap-none overflow-x-auto overscroll-x-contain pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden touch-pan-y focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-yellow focus-visible:ring-offset-2 focus-visible:ring-offset-[#0d1f38] active:cursor-grabbing"
    >
      <div
        ref={originalTrackRef}
        className="flex w-max shrink-0 gap-4 pr-4"
      >
        {cardNodes(false)}
      </div>
      {loopEnabled ? (
        <div
          aria-hidden="true"
          className="pointer-events-none flex w-max shrink-0 gap-4 pr-4"
        >
          {cardNodes(true)}
        </div>
      ) : null}
    </div>
  )
}
