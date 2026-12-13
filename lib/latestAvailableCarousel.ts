export function shouldLoopLatestAvailableCarousel(
  propertyCount: number,
  sequenceWidth: number,
  viewportWidth: number,
) {
  return propertyCount >= 2
    && viewportWidth > 0
    && Number.isFinite(sequenceWidth)
    && sequenceWidth >= viewportWidth
}

export function normalizeLatestAvailableScrollLeft(scrollLeft: number, sequenceWidth: number) {
  if (!Number.isFinite(scrollLeft) || !Number.isFinite(sequenceWidth) || sequenceWidth <= 0) {
    return scrollLeft
  }
  return scrollLeft >= sequenceWidth ? scrollLeft - sequenceWidth : scrollLeft
}

export function getLatestAvailableEndOffset(sequenceWidth: number, viewportWidth: number) {
  return Math.max(0, sequenceWidth - viewportWidth)
}
