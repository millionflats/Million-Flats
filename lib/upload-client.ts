export type PresignResponse = {
  uploadUrl: string
  objectUrl?: string
  publicUrl?: string
  key?: string
  bucket?: string
  region?: string
  expiresIn?: number
  uploadId?: string
  proof?: string
  expiresAt?: string
}

export type UploadPolicy = {
  allowedMimeTypes: readonly string[]
  allowedExtensions: readonly string[]
  maxSizeBytes: number
  retry?: {
    maxAttempts: number
    delayMs: readonly number[]
  }
}

export type UploadErrorCode =
  | 'INVALID_FILE'
  | 'UNAUTHORIZED'
  | 'PRESIGN_FAILED'
  | 'CORS_OR_CONFIGURATION'
  | 'NETWORK'
  | 'STORAGE_REJECTED'
  | 'FINALIZE_FAILED'
  | 'ABORTED'

export type UploadErrorStage = 'validate' | 'presign' | 'upload' | 'finalize'

export class UploadClientError extends Error {
  constructor(
    message: string,
    readonly code: UploadErrorCode,
    readonly stage: UploadErrorStage,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'UploadClientError'
  }
}

export type RunSignedUploadRequest = {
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
    presignData: PresignResponse
  }) => Promise<void>
  onProgress?: (percent: number) => void
  signal?: AbortSignal
}

export type SignedUploadOptions = {
  signal?: AbortSignal
  contentType?: string
  retry?: {
    maxAttempts: number
    delayMs: readonly number[]
  }
}

const DEFAULT_RETRY = {
  maxAttempts: 3,
  delayMs: [500, 1500],
} as const

async function parseEnvelope(response: Response): Promise<any> {
  const text = await response.text().catch(() => '')
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function logUploadIssue(context: string, details: Record<string, unknown>) {
  console.error(`[upload-client] ${context}`, details)
}

function safeExtension(filename: string) {
  const value = String(filename || '').trim().toLowerCase()
  const index = value.lastIndexOf('.')
  return index >= 0 ? value.slice(index + 1) : ''
}

function validateUploadFile(file: File, policy: UploadPolicy) {
  const mimeType = String(file.type || '').trim().toLowerCase()
  const extension = safeExtension(file.name)
  if (!file.size || !mimeType || !policy.allowedMimeTypes.includes(mimeType)
    || !policy.allowedExtensions.includes(extension)) {
    throw new UploadClientError(
      'The selected file type is not supported.',
      'INVALID_FILE',
      'validate',
      false,
    )
  }
  if (file.size > policy.maxSizeBytes) {
    throw new UploadClientError(
      `The selected file exceeds the ${Math.ceil(policy.maxSizeBytes / (1024 * 1024))} MiB limit.`,
      'INVALID_FILE',
      'validate',
      false,
    )
  }
}

function isRetryableStatus(status: number) {
  return [408, 429, 500, 502, 503, 504].includes(status)
}

function delay(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds))
}

async function classifyStatusZero(uploadUrl: string): Promise<UploadErrorCode> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'NETWORK'

  try {
    await fetch(`/robots.txt?upload-health=${Date.now()}`, {
      cache: 'no-store',
    })
  } catch {
    return 'NETWORK'
  }

  try {
    const url = new URL(uploadUrl)
    const bucket = url.pathname.split('/').filter(Boolean)[0]
    if (!bucket) return 'CORS_OR_CONFIGURATION'
    await fetch(`${url.origin}/${encodeURIComponent(bucket)}`, {
      method: 'HEAD',
      mode: 'cors',
      cache: 'no-store',
    })
    return 'CORS_OR_CONFIGURATION'
  } catch {
    return 'CORS_OR_CONFIGURATION'
  }
}

function uploadOnce(
  uploadUrl: string,
  file: File,
  contentType?: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
) {
  return new Promise<boolean>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new UploadClientError('The upload was cancelled.', 'ABORTED', 'upload', false))
      return
    }

    const request = new XMLHttpRequest()
    request.open('PUT', String(uploadUrl))
    request.timeout = 10 * 60 * 1000
    request.setRequestHeader('Content-Type', contentType || file.type || 'application/octet-stream')
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100))
    }
    request.onerror = async () => {
      const code = await classifyStatusZero(uploadUrl)
      reject(new UploadClientError(
        code === 'CORS_OR_CONFIGURATION'
          ? 'The browser blocked the storage request. The bucket CORS or endpoint configuration may need attention.'
          : 'The network interrupted the upload. Please retry.',
        code,
        'upload',
        code === 'NETWORK',
      ))
    }
    request.ontimeout = () => {
      reject(new UploadClientError(
        'The upload timed out. Please retry to get a fresh upload authorization.',
        'NETWORK',
        'upload',
        false,
      ))
    }
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        onProgress?.(100)
        resolve(true)
        return
      }
      logUploadIssue('upload_failed', { status: request.status })
      const message = request.status === 401 || request.status === 403
        ? 'Storage rejected the upload authorization. It may have expired or lack bucket write permission.'
        : request.status === 404
          ? 'The signed storage destination was not found. Retry to request a fresh upload authorization.'
          : request.status === 413
            ? 'Storage rejected this file because it exceeds the upload limit.'
            : request.status >= 500
              ? 'The storage service is temporarily unavailable. Please retry.'
              : 'Storage rejected the upload. Check the file format and retry.'
      reject(new UploadClientError(
        message,
        request.status === 401 || request.status === 403
          ? 'UNAUTHORIZED'
          : 'STORAGE_REJECTED',
        'upload',
        isRetryableStatus(request.status),
      ))
    }
    request.onabort = () => {
      reject(new UploadClientError('The upload was cancelled.', 'ABORTED', 'upload', false))
    }
    const abort = () => request.abort()
    signal?.addEventListener('abort', abort, { once: true })
    request.onloadend = () => signal?.removeEventListener('abort', abort)
    request.send(file)
  })
}

export async function requestPresign(endpoint: string, body: any) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  const json = await parseEnvelope(res)

  // Support both envelope { success: true, data: {...} } and legacy direct responses
  const payload = json && json.success && json.data ? json.data : json

  if (!res.ok) {
    const msg = json?.error?.message || json?.message || 'Failed to obtain upload URL'
    logUploadIssue('presign_failed', { endpoint, status: res.status, message: msg })
    throw new UploadClientError(
      String(msg),
      res.status === 401 || res.status === 403 ? 'UNAUTHORIZED' : 'PRESIGN_FAILED',
      'presign',
      false,
    )
  }

  if (!payload || !payload.uploadUrl) {
    throw new Error('Presign response missing uploadUrl')
  }

  return payload as PresignResponse
}

export async function uploadToSignedUrl(
  uploadUrl: string,
  file: File,
  onProgress?: (percent: number) => void,
  options?: SignedUploadOptions,
) {
  if (!uploadUrl) throw new Error('Missing upload URL')
  const retry = options?.retry || DEFAULT_RETRY
  const maxAttempts = Math.max(1, Math.floor(retry.maxAttempts))
  let lastError: UploadClientError | null = null

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await uploadOnce(uploadUrl, file, options?.contentType, onProgress, options?.signal)
    } catch (error) {
      if (!(error instanceof UploadClientError)) throw error
      lastError = error
      if (!error.retryable || attempt >= maxAttempts) throw error
      await delay(retry.delayMs[attempt - 1] ?? 1500)
    }
  }

  throw lastError || new UploadClientError(
    'Upload to storage failed. Please retry.',
    'STORAGE_REJECTED',
    'upload',
    false,
  )
}

export async function saveDocumentRecord(endpoint: string, payload: any) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })

  const json = await parseEnvelope(res)
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || 'Failed to save document record'
    throw new Error(String(msg))
  }

  return json?.data || json
}

export async function runSignedUpload(request: RunSignedUploadRequest) {
  validateUploadFile(request.file, request.policy)
  const presignBody = {
    ...request.presign.body,
    uploadId: request.uploadId,
  }
  let presignData: PresignResponse
  try {
    presignData = await requestPresign(request.presign.endpoint, presignBody)
  } catch (error) {
    if (error instanceof UploadClientError) throw error
    throw new UploadClientError(
      error instanceof Error ? error.message : 'Unable to prepare the upload.',
      'PRESIGN_FAILED',
      'presign',
      false,
    )
  }

  if (!presignData.uploadUrl || !presignData.key || !presignData.proof) {
    throw new UploadClientError(
      'The upload service returned an invalid response.',
      'PRESIGN_FAILED',
      'presign',
      false,
    )
  }

  await uploadToSignedUrl(
    presignData.uploadUrl,
    request.file,
    request.onProgress,
    { signal: request.signal, retry: request.policy.retry },
  )

  try {
    await request.finalize({
      key: presignData.key,
      objectUrl: presignData.objectUrl || presignData.publicUrl,
      presignData,
    })
  } catch (error) {
    throw new UploadClientError(
      error instanceof Error ? error.message : 'Unable to finalize the upload.',
      'FINALIZE_FAILED',
      'finalize',
      true,
    )
  }

  return {
    key: presignData.key,
    objectUrl: presignData.objectUrl || presignData.publicUrl,
    presignData,
  }
}

export default {
  requestPresign,
  uploadToSignedUrl,
  saveDocumentRecord,
  runSignedUpload,
}
