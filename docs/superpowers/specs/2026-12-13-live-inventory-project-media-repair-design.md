# Live Inventory and Project Media Repair

**Status:** Design for review  
**Date:** 2026-12-13  
**Scope:** Homepage Latest Available inventory and admin project-media uploads

## Goal

Repair the existing MillionFlats inventory and project-media experience without changing
the product design, property relationships, storage provider, or existing project-media
categories.

The coordinated release has two bounded workstreams:

1. Make Latest Available loop continuously, report verified publication age, and show
   compact locations.
2. Diagnose and repair the existing direct project-media upload flow, preserving
   authentication, category rules, and GCS storage.

## Root-Cause Assessment

### Latest Available motion

`LatestAvailableCarousel` already uses `requestAnimationFrame` at approximately 39 pixels
per second and pauses for several interactions. It is finite: autoplay is only enabled for
four or more records, stops at the maximum `scrollLeft`, and never wraps. The current issue
is the absence of a seamless loop and the arbitrary record-count gate, not a missing
animation loop.

### Publication time

`ManualProperty` has no `publishedAt` field, and the Latest Available DTO/query does not
select a publication timestamp. The query sorts by `updatedAt`, which can change during
ordinary edits. `submittedAt` is set when a listing enters review and is also reset by some
approval flows; several legacy/admin paths publish directly. It is therefore not a
universally reliable publication event time.

### Location presentation

The service already maps `locality`, `city`, and `region` into one comma-separated `location`
string, but the card ignores it and renders three separately labeled rows. Repeated values
are not deduplicated.

### Project media upload

The active storage provider in the application source is Google Cloud Storage: `lib/s3.ts`
is a compatibility facade over `getStorageProvider()`, and `GcsStorageProvider` creates
the V4 signed upload URLs. The project flow uploads directly from the browser and then calls
the authenticated finalize API.

The project hook currently has its own XHR transfer handling. Every `onerror` event is
reported as “Check your connection,” which hides CORS/preflight failures and other
status-zero causes. A non-2xx response also loses its storage response details. The finalize
route already verifies storage metadata and image signatures, and uses `uploadId` for a
project-media upsert.

The repository includes an exact-origin CORS file for the production domains, but repository
configuration does not prove that the deployed bucket currently has that policy. No
production bucket state, deployed runtime environment, or failed request response is
available in this workspace. Therefore the exact production storage rejection (CORS,
signature, permission, endpoint, or other provider response) remains unconfirmed. The
confirmed root defect is that the current client masks the failure stage and reason.

## Design Decisions

1. Keep the existing server-side ManualProperty query and public eligibility filter.
2. Add nullable `publishedAt` to `ManualProperty`; do not backfill by guessing from
   `createdAt`, `updatedAt`, or submission time. Existing records without a proven
   publication event remain outside the 24-hour feed until a future publication event.
3. Keep direct browser PUT to the current GCS V4 signed URL. Do not proxy large uploads or
   introduce another storage provider.
4. Reuse the existing shared `uploadToSignedUrl` transfer/error primitive. Project presign
   and finalize APIs remain responsible for project-specific authorization, metadata, and
   category behavior.
5. Inspect production GCS CORS read-only first. Apply only the existing narrowly scoped
   exact-origin policy if a production mismatch is verified and accessible; do not broaden
   bucket permissions or use wildcard origins.
6. Preserve uploaded objects after a database-finalization failure so the stable upload ID
   can safely retry finalization. Do not report completion until both storage verification
   and database persistence succeed.
7. When the upload modal is dismissed, allow the upload to continue and preserve its state.
   The explicit Remove action aborts the active request.

## Workstream A: Latest Available

### Publication lifecycle and query

Add `publishedAt DateTime? @map("published_at")` and
`@@index([status, sourceType, publishedAt, id])` to support the bounded recent-publication
query. The migration is additive and leaves existing timestamps unchanged.

Every successful lifecycle transition into `PUBLISHED` sets `publishedAt` to the transition
time. A transition that republishes a listing records the new event time. Ordinary edits,
property-detail updates, and status-preserving writes do not modify it. The status and
timestamp are written in the same Prisma mutation or transaction. The currently identified
transition units are:

- `lib/manualPropertyAdminLifecycle.ts` and the admin properties lifecycle route that calls it.
- `lib/services/manualPropertyGovernance.service.ts`.
- The approval branch in `lib/services/caseDecision.service.ts`.
- `app/api/admin/listings/[id]/approve/route.ts`.
- Published restoration in `app/api/admin/listings/[id]/restore/route.ts`.
- Reactivation/restoration of published agent listings in `lib/agentAdminLifecycle.ts`.

Search all `ManualProperty` updates that assign `PUBLISHED` before implementation and verify
this list against them. Archival, sold, rejection, and ordinary edit paths do not set or clear
`publishedAt`; only a new transition into the public state records a publication event.

The Latest Available query applies the existing public property predicate and additionally
requires `publishedAt >= now - 24 hours` and `publishedAt <= now`. It orders by
`publishedAt DESC` with the existing stable ID tie-breaker. Missing and future timestamps
are excluded.

### Relative timestamps

Add a reusable formatter that accepts a validated UTC instant and a reference instant:

- Less than one minute: `Posted just now`
- Under one hour: whole minutes, including singular `1 min`
- One to under 24 hours: whole hours, including singular `1 hour`
- Exactly 24 hours: `Posted 24 hours ago`
- Invalid, missing, future, or over-24-hour values: no display value

The carousel owns one shared minute-level clock rather than one timer per card. On each tick
it refreshes labels and removes cards that have passed the 24-hour boundary without a page
reload or server request.

### Location

Normalize locality, city, and region by trimming empty values and deduplicating
case-insensitively while preserving the original display spelling. Display the result in
that order on one line. An empty result uses `Location Not Available`. The visual line uses
single-line truncation and exposes the complete value via accessible text and a title.

### Carousel

Use configurable pixel-per-second motion with a default of 40. Measure the original card
sequence including its trailing inter-card gap. If the measured sequence width is zero,
render originals only and do not autoplay. Create one repeated visual sequence when the
original sequence width is greater than or equal to the viewport width; equality is
sufficient because the copy then covers exactly one viewport. Both sequences use identical
card widths and spacing, including the seam gap. During autoplay, once `scrollLeft` reaches
the measured original-sequence width, subtract exactly that width. Because the following
sequence is visually identical, the rebase does not change the pixels on screen. The same
normalization applies if manual scrolling enters the repeated sequence, including while
crossing an inter-card gap. The scroll handler rebases whenever `scrollLeft` reaches or
passes the measured sequence boundary. With content narrower than the viewport, render
only real records and do not autoplay.

Clones receive distinct keys prefixed separately from original property IDs, are hidden
from assistive technology, omit Contact controls, and cannot receive pointer or keyboard
interaction. Keyboard Home sets `scrollLeft` to zero; End sets it to
`max(0, originalSequenceWidth - viewportWidth)`, aligning the end of the last real card with
the viewport edge. Arrow keys move by the existing page-sized step and clamp to that same
real-sequence range; they do not focus or navigate into clones. Drag and native scroll may
enter the repeated sequence and are normalized at the sequence boundary.

Retain keyboard arrow/Home/End navigation, mouse drag, touch gesture, native horizontal
scrolling, hover/drag pause, and working Contact actions. Stop scheduling animation frames
while reduced motion is enabled, the document is hidden, the content cannot loop, or the
user is interacting. Observe size changes and clean up observers, listeners, and frames.

## Workstream B: Project Media Upload

### Client transfer and feedback

Keep the current project upload endpoints and `useMediaUpload` domain orchestration. Use
the shared `uploadToSignedUrl` transfer primitive for progress, bounded transient retries,
abort, and network/CORS/storage error classification. Its default is three total attempts
(500 ms and 1,500 ms delays); retry only network failures and HTTP 408, 429, 500, 502, 503,
or 504. Do not retry CORS/configuration, authorization, validation, abort, or permanent
storage rejection errors automatically. For XHR status zero: an aborted signal is
`ABORTED`; `navigator.onLine === false` or a failed no-store GET to
`/robots.txt?upload-health={nonce}` is `NETWORK`; otherwise, a CORS-mode HEAD probe to the
signed URL's GCS bucket endpoint classifies the failure as `CORS_OR_CONFIGURATION` whether
the response is 2xx/4xx/5xx or the browser blocks it. Never include the signed URL in
diagnostic output. User retry after an expired or
rejected URL requests a fresh presign response; the same upload ID and category are retained.
A finalization-only retry reuses the already-uploaded object and upload ID.

Validate empty files, exact supported MIME types, filename extensions, and the existing
size limit before network transfer. Keep server-side validation authoritative, including
the existing stored-media signature check. Do not silently drop unsupported files.
Progress remains below 100 until a successful storage response; the UI differentiates
uploading, finalizing, completed, and failed states. Only successful finalization displays
completion.

Closing the modal does not cancel the request. `ProjectMediaManager` keeps the shared
`MediaUploadDialog` component mounted while closed; the dialog's `useMediaUpload` hook
remains the owner of the file, upload ID, category, progress, and result state. The explicit
Remove action aborts the active request and removes that item. Reopening the dialog displays
the retained state. Retrying one item must not start a second concurrent attempt for the
same upload ID.

### API, metadata, and authorization

Presign continues to require the existing admin session, project existence, allowed category,
file policy, and unit-type ownership for floor plans. It returns a short-lived URL for the
same GCS project key namespace and signs the content type used by the browser.

Finalize continues to require the admin session, validate project/category/key scope, verify
the GCS object metadata and bytes, and persist the existing ProjectMedia or floor-plan
relationship. For a reused `(projectId, uploadId)`, identical key, category, MIME type, and
size returns the existing result; conflicting metadata returns HTTP 409 rather than
overwriting an unrelated or previously completed record. A missing object returns 404;
size/signature mismatch returns 400; permission or project-scope failures return 403; and
transient provider/configuration lookup failures return 503 with a correlation ID. Storage
metadata lookup errors must distinguish a missing object (`NOT_FOUND`) from a provider
failure (`PROVIDER`).

Generate or propagate a request correlation ID and log only sanitized context: project ID,
authenticated user ID, upload ID, provider, stage, file name/type/size, status, and safe
error code. Never log signed URLs, credentials, or file contents.

An uploaded object whose metadata finalization fails remains available for an idempotent
retry. No database media row is created before object verification. Existing public/private
storage policy and project deletion behavior are not broadened or bypassed.

### Production configuration

The source configuration is in `lib/storage/storage.config.ts`; it requires
`GCP_PROJECT_ID` and `GCP_STORAGE_BUCKET`, with credentials supplied by the existing GCP
credential mechanisms. Secret values must not be printed or returned to the browser.

Compare the actual deployed bucket CORS against `scripts/gcs-cors.json`. If and only if a
mismatch is verified, apply the exact approved origins and required PUT/OPTIONS and
Content-Type behavior using the existing operations runbook. Do not mutate CORS at runtime,
enable wildcard origins, make private objects public, or modify unrelated environment
settings.

## Test Plan

### Inventory

- Formatter boundaries: just now, 1/5/30/59 minutes, 1/12/23/24 hours, invalid, missing,
  future, and older than 24 hours.
- Query: include only public listings with verified publication time inside the UTC 24-hour
  window; exclude null, future, and expired records.
- Lifecycle: publish and republish set the event time; ordinary edits preserve it; all
  existing successful publication pathways are covered.
- Location formatting: full examples, missing fields, whitespace, and case-insensitive
  duplicates.
- Carousel: one/two/many records, loop seam, speed, hover, drag/touch, keyboard, reduced
  motion, tab visibility, no duplicate keys/contact controls, and no page-level overflow.
  Include zero-width, content exactly viewport width, content narrower than viewport, and
  rebasing from both a card body and a mid-gap position.

### Project uploads

- Client validation for supported/unsupported MIME and extension, empty and oversized files.
- Signed PUT progress and success only after the provider response; status-zero CORS/network
  classification; bounded transient retry; fresh presign after user retry.
- Cancel/remove, close-and-reopen state, and duplicate concurrent retry prevention.
- Route checks for authentication, project/category validation, and exact file metadata.
- Finalize checks for object missing/provider failure, size/signature mismatch, persistence
  failure, identical idempotent retry, conflicting upload ID, Hero/Other category, and
  project association.
- Regression checks for existing media library load/delete and existing media URLs.

Run the smallest relevant Jest selectors first, then TypeScript/Prisma validation and the
production build. A successful local test is not a production storage verification.

## Rollout and Completion Criteria

1. Review and apply the additive database migration through the existing deployment workflow.
2. Deploy the application after the migration is available.
3. Read the actual production bucket CORS and verify both production origins.
4. If a mismatch exists, apply the authorized exact-origin correction and verify preflight.
5. From the production admin UI, upload a real image and confirm a successful GCS object
   metadata read, database row, project/category association, and visibility in the media
   library.
6. Verify the production homepage carousel, current relative timestamps, and location line.

Do not claim production completion if deployed configuration access or the actual browser
smoke test is unavailable. Report each blocked verification explicitly. No existing media
objects or property records are deleted or replaced.
