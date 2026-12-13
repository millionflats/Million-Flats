# Cross-System Upload Repair Design

## Status

Approved for implementation by repository workflow defaults where the user was unavailable.

## Goal

Repair document, photo, image, brochure, banner, and video uploads across the public website and admin panel without changing domain behavior or weakening authorization.

The repair must:

- Make browser direct uploads reliable against Google Cloud Storage.
- Use one shared upload contract for all direct signed-upload surfaces.
- Preserve private document access and existing public/private key namespaces.
- Prevent false success when storage succeeds but database finalization fails.
- Provide actionable, safe errors without exposing signed URLs or credentials.
- Add a repeatable production CORS and browser smoke-test process.

## Verified Context

- The repository uses direct browser `PUT` uploads to GCS signed URLs through `lib/upload-client.ts`.
- `createSignedPutUrlForKey` creates V4 signed URLs and sets `Content-Type` and cache-control on the signed request.
- The agent verification screenshot shows a failed browser `PUT` to `storage.googleapis.com`; the request is shown with provisional headers and no usable response. This is consistent with a CORS/preflight or signed-request mismatch.
- The repository has no checked-in GCS bucket CORS configuration or operational CORS test.
- The direct upload helper currently:
  - rejects only on XHR network or non-2xx status,
  - does not classify CORS/configuration failures,
  - does not expose a safe retry/abort contract,
  - logs only status, but its caller and other helpers have inconsistent error handling.
- Agent document upload uses `POST /api/agent/documents/presign`, then `PUT`, then `POST /api/agent/documents`.
- Agent profile photos use server-side `multipart/form-data` upload, while agent documents use direct signed upload.
- Video uploads use the same direct signed-upload helper and require the same CORS behavior.
- Public/admin property, project, blog, banner, ecosystem, and developer upload flows also use signed PUT URLs or direct server upload helpers.
- Existing storage migration documentation explicitly says bucket CORS must be configured when browser signed uploads remain direct.

## Decisions

1. **Keep direct browser signed uploads.** Backend proxying is unsuitable for large videos and would create a second upload architecture with serverless body, memory, timeout, and cost risks.
2. **Centralize the browser contract.** One shared helper owns validation, presign request, signed PUT, retries, progress, abort, and safe error classification.
3. **Keep domain authorization in existing APIs.** Presign and finalize routes retain their current role checks and domain-specific limits.
4. **Revalidate on the server.** MIME type, extension, size, and domain-specific limits are checked again in each presign API.
5. **Finalize only after verified storage.** Database records are written only after the signed upload succeeds. APIs that require object verification check storage metadata or bytes before finalizing.
6. **Rollback orphaned objects.** When database finalization fails after storage upload, delete the newly uploaded object where the route has a safe cleanup path.
7. **Keep existing key namespaces.** Public objects remain under `public/`; private documents and videos remain under `private/`; protected assets remain under `protected/`.
8. **Configure exact-origin CORS.** The GCS bucket allows only approved production/staging origins and required methods/headers. Wildcard origins and wildcard exposed headers are prohibited.
9. **Preserve public delivery.** Existing CDN/GCS public asset resolution remains unchanged. Private reads remain authorization-gated and short-lived.
10. **Use a bounded rollout.** Stage CORS and code, run browser smoke tests, then deploy production with a rollback path.

## Architecture

### Shared browser upload contract

Add a typed upload workflow in `lib/upload-client.ts` or a focused module imported by it:

1. Accept a selected `File`, domain upload policy, presign endpoint, and optional progress/abort callbacks.
2. Validate:
   - non-empty file,
   - exact allowed MIME types,
   - extension/MIME consistency,
   - configured maximum byte size,
   - domain-specific maximum duration where the route can inspect it.
3. Request a presigned URL from the authenticated API.
4. Validate the presign response shape and reject missing/invalid URLs before transfer.
5. PUT the file to GCS with `Content-Type` exactly matching the presign request.
6. On success, call the domain-specific finalize/save endpoint.
7. Return a typed result or throw a typed upload error.

The shared helper must not expose signed URLs in logs or error details.

The concrete contract is:

```ts
type UploadPolicy = {
  allowedMimeTypes: readonly string[]
  allowedExtensions: readonly string[]
  maxSizeBytes: number
  retry?: { maxAttempts: number; delayMs: readonly number[] }
}

type UploadRequest = {
  file: File
  policy: UploadPolicy
  uploadId: string
  presign: {
    endpoint: string
    body: Record<string, unknown> & { uploadId: string }
  }
  finalize: (result: {
    key: string
    objectUrl?: string
    presignData: Record<string, unknown>
  }) => Promise<void>
  onProgress?: (percent: number) => void
  signal?: AbortSignal
}

type PresignResponse = {
  uploadId: string
  signedUrl: string
  key: string
  objectUrl?: string
  expiresAt: string
  proof: string
}

type UploadError = {
  code:
    | 'INVALID_FILE'
    | 'UNAUTHORIZED'
    | 'PRESIGN_FAILED'
    | 'CORS_OR_CONFIGURATION'
    | 'NETWORK'
    | 'STORAGE_REJECTED'
    | 'FINALIZE_FAILED'
    | 'ABORTED'
  stage: 'validate' | 'presign' | 'upload' | 'finalize'
  message: string
  retryable: boolean
}
```

The helper returns `{ key, objectUrl?, presignData }` after finalization succeeds. The
`finalize` callback owns the domain save/complete request and must return a rejected promise
for a failed response. `AbortSignal` cancels the active XHR/fetch and maps to `ABORTED`.

The presign response shape is exact:

- `uploadId`: client-generated UUID used for idempotency,
- `signedUrl`: one-time GCS V4 write URL,
- `key`: canonical versioned storage key,
- `objectUrl`: optional public/CDN URL for public assets,
- `expiresAt`: ISO timestamp,
- `proof`: opaque server-signed token binding `uploadId`, authenticated identity, key,
  MIME type, size, and expiry.

The helper validates URL scheme, key prefix, expiry, and proof presence before transfer.
The finalize/save route validates `proof` and the exact key before database mutation. The proof
is signed with a dedicated upload-proof secret or the application's existing server secret;
it is never accepted as a browser-supplied trusted value.

The client generates `uploadId` once per file attempt and sends it in the presign request.
Every presign route validates it as a UUID and includes it in the server-signed proof.

The initial per-surface policies are:

| Surface | MIME/extension policy | Maximum |
| --- | --- | --- |
| Agent/developer documents | JPG, PNG, WebP, PDF | 15 MiB for agent; 10 MiB for developer |
| Agent profile photo | JPG, PNG, WebP | 5 MiB |
| Property/project images | JPG, PNG, WebP, AVIF where the route already permits it | route-specific existing limit |
| Project brochures | PDF | route-specific existing limit |
| Blog/banners/ecosystem images | exact route-specific image types | route-specific existing limit |
| Public/admin video reels | MP4, WebM | configured 100 MiB default, 500 MiB hard cap |

The implementation must not broaden a route's existing policy.

### Domain adapters

Existing UI surfaces supply a domain policy and callbacks, not upload implementation:

- Agent/developer verification documents
- Agent profile photo
- Property/project media and brochures
- Blog featured images
- Hero/ecosystem banners
- Ecosystem partner media
- Admin/public video reels

Each route continues to own:

- authentication and authorization,
- allowed document/media types,
- size limits,
- storage key construction,
- database record shape,
- post-upload verification/finalization.

### Data flow

For direct signed uploads:

`UI file selection`
→ `shared local validation`
→ `authenticated presign API`
→ `server MIME/size/key validation`
→ `signed GCS PUT`
→ `storage metadata/bytes verification where required`
→ `database save/finalize`
→ `UI success`

If the browser transfer fails, no database record is finalized. If storage succeeds and database finalization fails, the route deletes the new object when it is safe to do so and returns a retryable error.

### Existing server upload flows

Agent profile photo uploads currently send `multipart/form-data` to a Next.js route. They remain server uploads, but must share the same:

- MIME/size validation,
- safe error mapping,
- database update rollback behavior,
- previous-object cleanup rules,
- UI error messages.

The repair does not move these server uploads to signed browser transfer unless a later measured requirement demonstrates it.

## Validation and Error Handling

### Client validation

The client validates selected files before network work:

- allowed exact MIME types,
- extension consistency,
- file size,
- non-empty file,
- domain-specific accept rules.

Client validation is feedback only. Every route revalidates request values.

### Server validation

Presign routes must validate:

- authenticated identity,
- domain type,
- exact MIME type,
- size integer and configured maximum,
- filename safety,
- key namespace,
- domain-specific metadata.

The server must reject MIME/extension mismatches instead of trusting the browser.

For document and media finalize routes, storage metadata is the verification source:

- read GCS metadata for the authenticated key,
- compare `contentType` and `sizeBytes` to the presign/request values,
- reject a mismatch with `STORAGE_METADATA_MISMATCH`,
- delete the newly uploaded object on a mismatch,
- return `STORAGE_METADATA_UNAVAILABLE` for a transient metadata read failure,
- never accept a request-only MIME/size value as proof that the object is valid.

When a route inspects bytes or duration (for example video reels), the route must also
compare measured content against the saved MIME type and declared size. A media inspector
failure remains retryable; invalid media is terminal and the object is deleted when the route
can safely identify it as newly uploaded.

### Signed PUT behavior

The shared helper:

- uses `XMLHttpRequest` or `fetch` with a compatible progress/abort contract,
- sets only the headers required by the signed URL,
- retries transient network failures with bounded attempts,
- does not retry permanent CORS, auth, or invalid-request failures,
- reports a typed stage: `validate`, `presign`, `upload`, `finalize`,
- returns a safe user message and a stable internal code.

Upload failures are classified as:

- `INVALID_FILE`,
- `UNAUTHORIZED`,
- `PRESIGN_FAILED`,
- `CORS_OR_CONFIGURATION`,
- `NETWORK`,
- `STORAGE_REJECTED`,
- `FINALIZE_FAILED`,
- `ABORTED`.

The UI displays the safe message. Provider details and signed URLs are never included in logs or responses.

For a status `0` upload response, classification is deterministic:

1. If `AbortSignal` aborted, return `ABORTED`.
2. If `navigator.onLine === false`, return `NETWORK`.
3. Perform a same-origin `GET /robots.txt?upload-health=...` with `cache: 'no-store'`.
4. If the same-origin probe fails, return `NETWORK`.
5. Perform a GCS CORS probe from the browser using a `HEAD` request to the configured
   bucket endpoint with `mode: 'cors'` and `cache: 'no-store'`.
6. If the GCS probe returns a CORS response (including a 404/403 response), return
   `CORS_OR_CONFIGURATION` only when the signed PUT status was `0`.
7. If the GCS probe fails while the same-origin probe succeeds, return
   `CORS_OR_CONFIGURATION`.

The default retry policy is two retries after the initial attempt, with delays of 500 ms and
1,500 ms. Retry only `NETWORK`, HTTP 408, 429, 500, 502, 503, and 504. Never retry
`CORS_OR_CONFIGURATION`, `UNAUTHORIZED`, `INVALID_FILE`, `ABORTED`, or a permanent
storage rejection. A retried upload uses the same presign URL and object key; a new presign
is requested only after the existing URL has expired or the route explicitly requires one.

### Rollback and idempotency

- A failed signed PUT leaves no database record.
- A failed database save/finalize removes the newly created object.
- A replacement upload updates the database only after the new object is verified.
- The previous object is deleted only after the database points to the new object.
- Every direct replacement presign creates a new versioned key. The database stores the new
  key only after storage verification and finalization succeeds. The previous key is deleted
  only after the pointer commit succeeds; failed old-object deletion is logged for existing
  storage cleanup rather than reported as upload failure.
- A route that cannot produce a distinct versioned key must not overwrite an existing object.
  It must fail preparation instead of using a fixed replacement key.
- The save/finalize route verifies that `s3Key` is the exact key returned by the authenticated
  presign flow and is under the authenticated user's required namespace. It also verifies that
  `fileUrl` resolves to the same key.
- Video and document retries reuse the existing upload ID/key where the route already supports idempotency.
- UI retry does not create a second database record or silently overwrite a prior successful record.
- The client-generated `uploadId` is stable across presign/upload/finalize retries. The server
  uses it to detect duplicate finalize requests:
  - same `uploadId`, current proof, key, and metadata: return the existing successful result,
  - same `uploadId` with a different key or metadata: return conflict,
  - an incomplete upload/finalize result may obtain a fresh signed URL for the same key only
    when the route's lifecycle permits it,
  - a completed database record is never overwritten by a retry.
- A refreshed signed URL/proof is permitted only for the same incomplete `uploadId`,
  authenticated identity, key, MIME type, and size. The refreshed proof may have a later
  expiry but is not an authorization to change metadata or storage key. The server replaces
  the session's current proof and invalidates the prior proof. Finalize accepts only the
  current proof. A completed record remains immutable; a different proof, metadata, or key
  returns conflict.
- A route that already has a durable idempotency key reuses it. A route without one adds a
  narrowly scoped upload/session record or a unique database constraint as part of the
  implementation plan; no route relies only on UI state for idempotency.

## GCS CORS and Deployment

The GCS bucket CORS configuration is external to application code and must be applied with the hosting provider's operational tooling.

Configuration requirements:

- exact production origins: `https://millionflats.com` and `https://www.millionflats.com`,
- staging CORS is gated until an exact approved staging origin is verified; no staging origin
  is currently evidenced in the repository, so staging is not added to the production CORS
  JSON until deployment configuration confirms it,
- no wildcard origin,
- `PUT` and `OPTIONS`,
- `POST` and `HEAD` only where the existing route requires them,
- explicit `Content-Type`; this is the only request header required by the current direct
  signed PUT client,
- no `x-goog-*` request header is required by the current direct signed PUT client;
  future resumable uploads must add only the exact required header(s),
- no wildcard exposed headers.

`Cache-Control` is passed to `createSignedPutUrlForKey` as GCS `responseCacheControl`
query/signing state, not as a browser request header. The browser helper therefore does not
add a `Cache-Control` CORS request header. If the GCS signing implementation changes to
require a browser `Cache-Control` request header, the CORS JSON, signed header set, and
browser helper must be updated together before rollout.

The CORS JSON and application of it must be documented in a runbook. The runbook must include:

- the exact `gcloud storage buckets update ... --cors-file=...` command or equivalent,
- a preflight request from the production origin,
- a signed PUT smoke test,
- rollback instructions to the prior CORS JSON,
- confirmation that private key prefixes remain private.

The application must not create or mutate bucket CORS at runtime.

## UI Behavior

All upload surfaces show:

- selected file and safe size/type feedback,
- upload stage and progress where supported,
- actionable error text,
- retry for transient failures,
- no false success,
- disabled controls while an upload is active.

The agent verification page additionally:

- preserves the existing required/optional document rules,
- allows replacing a rejected or pending document,
- refreshes document state after save,
- uses a signed read URL for preview,
- never falls back to an unsigned private URL.

The admin agent review page:

- uses the admin signed-read endpoint,
- shows a clear preview failure rather than a silent fallback,
- keeps document approval/rejection status consistent with the agent record.

## Testing and Acceptance

### Unit and route tests

1. Presign routes reject malformed, unsupported, mismatched, empty, and oversize files.
2. The shared helper correctly classifies CORS, network, storage, and finalize failures.
3. Transient failures retry within a bounded count; permanent failures do not retry.
4. A failed database save deletes the newly uploaded object.
5. A failed replacement does not delete the previous object or change the database record.
6. Agent document save verifies object existence and MIME/size before creating/updating a record.
7. Agent/admin video presign and finalize retries remain idempotent.
8. Private document preview requires authentication and authorization.
9. Admin preview cannot expose private objects through an unsigned fallback.
10. Public image/profile replacement keeps existing URLs and cleanup behavior.

### Browser smoke tests

Run from the actual production origin:

1. Upload and preview a government identity document.
2. Upload and replace an agent profile photo.
3. Upload a property/project image and video.
4. Upload a project brochure.
5. Upload an admin video reel and finalize it.
6. Confirm the browser preflight succeeds for the exact origin.
7. Confirm storage failure and database-finalize failure show actionable errors.
8. Confirm no signed URL or credential appears in console logs or error text.

### Repository validation

Run the smallest relevant Jest tests, targeted TypeScript/type checks, lint where configured, and the production build. A live GCS smoke test requires production credentials and bucket access.

## Rollout and Rollback

1. If an exact approved staging origin is verified, apply staging CORS and run browser smoke
   tests; otherwise skip staging CORS and explicitly mark staging rollout blocked.
2. Deploy shared helper and route hardening to staging when an origin exists.
3. Verify all document/photo/video workflows.
4. Apply the exact production CORS to production.
5. Deploy code and run the production smoke test.
6. If upload failures remain, roll back code first; retain the prior CORS configuration only if the prior behavior requires it.
7. Do not remove old AWS compatibility paths until all GCS upload/read/delete workflows are verified.

## Explicitly Deferred

- Moving large video uploads behind a backend proxy.
- Adding a new storage provider or database schema.
- Changing public asset CDN behavior.
- Automatic transcoding or thumbnail generation.
- Broad cleanup of unrelated upload code outside the listed surfaces.
