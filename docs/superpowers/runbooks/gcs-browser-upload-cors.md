# GCS Browser Upload CORS Runbook

## Scope

This configuration supports direct browser signed `PUT` uploads to the GCS bucket.
It allows only the two live MillionFlats production origins. It does not allow wildcard
origins, staging origins, or browser request headers beyond the current direct upload
contract.

The current browser helper sends only `Content-Type`. The signed URL includes the
`responseCacheControl` state, but the browser does not send a `Cache-Control` request
header. If a future upload uses resumable upload or another `x-goog-*` request header,
update this runbook, the CORS JSON, and the browser helper together.

## Prerequisites

- A GCP identity with `storage.buckets.get` and `storage.buckets.update` permissions.
- The production bucket name, normally `millionflats-media`.
- A verified staging origin before staging CORS is added.
- A browser session on the actual production origin.

Do not apply this configuration with a wildcard origin.

## Apply

Review `scripts/gcs-cors.json`, then run:

```powershell
gcloud storage buckets update gs://millionflats-media --cors-file=scripts/gcs-cors.json
```

If the bucket name is different, replace `millionflats-media` with the exact production
bucket. Do not use a bucket name from an unverified environment variable.

If `gcloud` is unavailable, an authorized operator can apply the same policy in Google
Cloud Console: Cloud Storage > Buckets > `millionflats-media` > Configuration >
Cross-origin resource sharing > Edit CORS configuration. Do not grant the application
runtime identity bucket-update permissions just to perform this one-time configuration.

## Verify the applied configuration

```powershell
gcloud storage buckets describe gs://millionflats-media --format="json(cors)"
```

The output must contain exactly:

- origins: `https://millionflats.com`, `https://www.millionflats.com`
- methods: `PUT`
- response headers: `Content-Type`, `ETag`
- no wildcard origin

## Preflight test

The HTTP status alone is not proof that CORS is enabled. Confirm the response includes
`Access-Control-Allow-Origin` for the exact requested origin:

```powershell
curl.exe -sS -D - -o NUL -X OPTIONS "https://storage.googleapis.com/millionflats-media/public/projects/cors-health-check" `
  -H "Origin: https://millionflats.com" `
  -H "Access-Control-Request-Method: PUT" `
  -H "Access-Control-Request-Headers: content-type"
```

Repeat with `https://www.millionflats.com`. Both responses must include the matching
`Access-Control-Allow-Origin` header and allow the `PUT` method and `Content-Type`
request header. `OPTIONS` is the browser's preflight request and should not be listed as
an allowed bucket method. A `200` response without the CORS headers is a failed preflight.

From a browser console on `https://millionflats.com`:

```javascript
fetch('https://storage.googleapis.com/millionflats-media/', {
  method: 'HEAD',
  mode: 'cors',
  cache: 'no-store',
})
  .then((response) => console.log(response.type, response.status))
  .catch((error) => console.error(error))
```

The browser must receive a CORS response. A 403 or 404 response is acceptable for this
probe; a network/CORS rejection is not.

Repeat from `https://www.millionflats.com`.

## Latest audit result

On 2026-12-13, the bucket preflight returned HTTP 200 without
`Access-Control-Allow-Origin` for either production origin. This indicates the active
bucket CORS policy does not currently authorize the browser upload request. The
approved exact-origin CORS configuration was not applied during this audit because
the workspace has no `GCP_PROJECT_ID` or GCS administration credentials. Re-run the
preflight and verify the applied bucket policy after an authorized operator applies
`scripts/gcs-cors.json`.

## Signed PUT smoke test

1. Open the agent verification page.
2. Upload a small PDF government identity document.
3. Confirm the browser sends a `PUT` to `storage.googleapis.com`.
4. Confirm the upload completes and the document record is saved.
5. Open the document preview and confirm the private signed read URL works.
6. Repeat with an agent profile photo and an admin video upload.

The browser console must not contain a signed URL or credential.

## Rollback

Save the current CORS JSON before changing it:

```powershell
gcloud storage buckets describe gs://millionflats-media --format="json(cors)" > cors-before.json
```

To restore the prior configuration, use the saved JSON with the same bucket update command.
If the prior configuration is unavailable, stop the rollout and restore the last known
approved CORS JSON from the deployment record.

## Production gate

Do not claim the upload repair is live until:

- the applied CORS JSON matches the verified production origins,
- both production origins pass the browser preflight probe,
- agent documents, profile photos, property/project media, brochures, and videos pass
  browser smoke tests,
- private document preview remains authorization-gated,
- no signed URL or credential appears in logs or browser error text.
