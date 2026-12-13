# Latest Available Homepage Carousel

**Status:** Approved for implementation by repository workflow defaults where the user was unavailable  
**Date:** 2026-12-13  
**Scope:** Public homepage Latest Available section

## Goal

Add a lightweight, text-only Latest Available carousel immediately above Associated Companies.

The section must reuse existing `ManualProperty` records and the existing property inquiry workflow. It must not add a database table, duplicate records, property images, a separate API, or hardcoded listings.

## Existing Architecture Reused

- `app/page.tsx` owns the public homepage section order.
- `AssociatedCompanies` is an existing independent component and will remain unchanged.
- `ManualProperty` is the authoritative property listing model.
- `MANUAL_PROPERTY_PUBLIC_STATUS` defines the existing public status (`PUBLISHED`).
- `/api/properties` already applies the marketplace public filter:
  - `status = PUBLISHED`
  - `sourceType = MANUAL`
  - approved agent
  - active agent user
- `PropertyInquiryButton`, `PropertyInquiryForm`, `/api/leads/property-inquiry`, and `createPropertyInquiry` form the existing property-specific contact workflow.
- `formatCurrencyAmount` from `lib/country.ts` is the existing centralized currency formatter.

## Decisions

1. **Use a focused server-side service.** Add `lib/latestAvailableProperties.ts` and query Prisma directly from the server-rendered homepage. This avoids an internal HTTP round trip and keeps the section bounded.
2. **Reuse the public marketplace eligibility rules.** Do not create a second lifecycle. The service uses the same status, source, approved-agent, and active-user constraints as `/api/properties`.
3. **Use `updatedAt` for latest ordering.** The schema has no dedicated `publishedAt`. `updatedAt` is the only authoritative timestamp available for latest availability/change ordering; `createdAt` is not treated as publication time.
4. **Fetch 12 records.** This is enough for useful desktop scrolling while keeping the homepage query bounded.
5. **Do not duplicate cards.** The carousel has no artificial infinite loop. Auto-scroll is finite and stops at the end; it is disabled when there is no overflow or when the record count is too small.
6. **Keep contact behavior existing.** Reuse `PropertyInquiryButton`; extend only optional property context props for country and display currency.
7. **Treat invalid currency metadata as unavailable.** Never infer currency from browser location, IP, session, or user country. Invalid/missing country/currency metadata renders `Price on Request`.

## Data Contract

The service selects:

- `id`
- `category`
- `propertyType`
- `carpetArea`
- `price`
- `currency`
- `intent`
- `paymentFrequency`
- `locality`
- `city`
- `region`
- `countryCode`
- `countryIso2`
- `title`
- `bedrooms`
- `updatedAt`

The query:

```ts
where: {
  status: MANUAL_PROPERTY_PUBLIC_STATUS,
  sourceType: 'MANUAL',
  agent: {
    approved: true,
    user: { status: 'ACTIVE' },
  },
}
orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }]
take: 12
```

The service returns a serializable, UI-safe shape. It does not return agent details, media, internal moderation fields, or database errors.

## Card Mapping

Each card contains these fields in order:

1. **Property Type**: `category`
   - `RESIDENTIAL` -> `Residential`
   - `COMMERCIAL` -> `Commercial`
   - `LAND` -> `Plot / Land`
2. **Unit Type**: `propertyType`
   - Display the stored value exactly.
   - Missing value -> `Not Available`.
3. **Carpet Area**: `carpetArea`
   - Format with thousands separators and append `Sq. Ft`.
   - Missing/invalid value -> `Not Available`.
   - Never use `squareFeet`, `plotArea`, or any other area field as a substitute.
4. **Price**:
   - Require valid `countryCode` and `currency`.
   - `INDIA` + `INR` -> existing INR formatter.
   - `UAE` + `AED` -> existing AED formatter.
   - Invalid/missing pair or invalid/non-positive price -> `Price on Request`.
   - Rental frequency uses the stored `paymentFrequency` only; do not infer a frequency.
5. **Area**: `locality` only.
   - Missing -> `Location Not Available`.
6. **City**: `city`.
   - Missing -> `City Not Available`.
7. **State / Emirate**: `region`.
   - Missing -> `State / Emirate Not Available`.
8. **Contact**: existing property inquiry button.

The card intentionally does not show images or promotional graphics.

## Components

### `lib/latestAvailableProperties.ts`

- Owns the bounded Prisma query.
- Applies public lifecycle and agent visibility rules.
- Converts database values to a safe UI DTO.
- Catches and logs server failures at the caller boundary, without exposing internal details.

### `components/LatestAvailable.tsx`

- Async server component.
- Calls the service.
- Returns `null` on failure or no records.
- Renders the semantic section and heading.

### `components/LatestAvailableCarousel.tsx`

- Client component.
- Renders the text-only cards.
- Owns pointer, touch, hover, visibility, reduced-motion, keyboard, and animation behavior.
- Reuses `PropertyInquiryButton` for every card.

No new API route is introduced.

## Homepage Placement

In `app/page.tsx`, render `LatestAvailable` immediately before `AssociatedCompanies`.

Associated Companies remains unchanged and continues to render immediately after Latest Available.

## Carousel Behavior

- Horizontal overflow only; cards never wrap.
- Consistent card width and height.
- `requestAnimationFrame` advances `scrollLeft` at a medium, frame-rate-normalized speed.
- No React state updates occur per animation frame.
- Auto-scroll only when `scrollWidth > clientWidth` and there are at least four records.
- Finite behavior: when the end is reached, motion stops rather than jumping or duplicating cards.
- Pause while hovered, dragging, touching, or when the tab is hidden.
- Respect `prefers-reduced-motion`.
- Resume after interaction ends if the container still has remaining scroll distance.
- Keyboard arrow keys and Home/End move the container; normal tab focus remains available.
- Pointer drag starts only from non-interactive card content.
- Buttons and links are excluded from drag initiation, preventing accidental Contact activation.

## Contact Integration

The existing `PropertyInquiryButton` opens `PropertyInquiryForm`, which submits to `/api/leads/property-inquiry`.

Latest Available passes:

- `property.id`
- property title/location/type/bedroom context
- property country
- property display currency

The existing form and button accept optional country/currency props so existing callers remain unchanged.

The inquiry API and `createPropertyInquiry` remain authoritative. The API resolves the property again by ID and creates the existing lead type. No new lead system or contact form is introduced.

## Failure Handling

| Scenario | Behavior |
| --- | --- |
| No records | Hide section |
| Query failure | Log server error and hide section |
| One property | Show one card, no autoplay |
| Two or three properties | Show cards, no autoplay |
| Missing carpet area | `Not Available` |
| Missing locality | `Location Not Available` |
| Missing city/state | Neutral fallback |
| Missing/invalid price metadata | `Price on Request` |
| Invalid price | `Price on Request` |
| Sold/archived/rejected/draft property | Excluded by public status filter |
| Updated property | Reflected by the next server render/query |
| Contact API failure | Existing form error feedback |
| Reduced motion | No auto-scroll |
| Hidden tab | No auto-scroll |

## Validation

- Confirm public filter parity with `/api/properties`.
- Verify actual database records for Ahmedabad, Bangalore, Mumbai, and Dubai.
- Confirm category, propertyType, carpetArea, locality, city, region, intent, and ID mapping.
- Confirm INR/AED formatting and no browser-location currency dependency.
- Confirm rental frequency uses stored value only.
- Confirm contact opens with the correct property ID and country/currency context.
- Test hover, drag, touch, keyboard, tab inactivity, reduced motion, finite end behavior, and small counts.
- Test desktop/tablet/mobile widths and ensure the page itself does not overflow.
- Test homepage order: Latest Available immediately above Associated Companies.
- Run targeted Jest tests, TypeScript checking, and the repository build.

## Non-Goals

- No property photos or image placeholders.
- No database migration.
- No duplicate property records.
- No hardcoded listings.
- No separate API.
- No changes to Associated Companies.
- No changes to unrelated homepage sections.
