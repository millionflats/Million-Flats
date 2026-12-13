import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { uploadToSignedUrl } from '@/lib/upload-client'

describe('signed upload diagnostics', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('does not log the signed URL when storage rejects an upload', async () => {
    const xhr = {
      upload: {},
      open: jest.fn(),
      setRequestHeader: jest.fn(),
      send: jest.fn(),
      status: 0,
      responseText: '',
      statusText: '',
      onload: null as ((event: ProgressEvent) => void) | null,
      onerror: null as ((event: ProgressEvent) => void) | null,
    }
    xhr.send.mockImplementation(() => {
      xhr.status = 403
      xhr.responseText = 'Access denied'
      xhr.onload?.(new ProgressEvent('load'))
    })
    jest.spyOn(global, 'XMLHttpRequest').mockImplementation(() => xhr as unknown as XMLHttpRequest)
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    const signedUrl = 'https://storage.test/upload?signature=private-signature'

    await expect(uploadToSignedUrl(signedUrl, new File(['video'], 'reel.mp4', { type: 'video/mp4' })))
      .rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        stage: 'upload',
        message: 'Storage rejected the upload authorization. It may have expired or lack bucket write permission.',
      })

    expect(consoleError).toHaveBeenCalledWith('[upload-client] upload_failed', { status: 403 })
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('private-signature')
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('Access denied')
  })

  it('classifies a status-zero failure as CORS when same-origin access succeeds', async () => {
    const xhr = {
      upload: {},
      open: jest.fn(),
      setRequestHeader: jest.fn(),
      send: jest.fn(),
      status: 0,
      responseText: '',
      statusText: '',
      onload: null as ((event: ProgressEvent) => void) | null,
      onerror: null as ((event: ProgressEvent) => void) | null,
      onabort: null as ((event: ProgressEvent) => void) | null,
      onloadend: null as ((event: ProgressEvent) => void) | null,
      abort: jest.fn(),
    }
    xhr.send.mockImplementation(() => {
      xhr.onerror?.(new ProgressEvent('error'))
    })
    jest.spyOn(global, 'XMLHttpRequest').mockImplementation(() => xhr as unknown as XMLHttpRequest)
    const fetchMock = jest.fn()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error('cors rejected'))
    global.fetch = fetchMock as unknown as typeof fetch

    await expect(uploadToSignedUrl(
      'https://storage.googleapis.com/millionflats-media/private/file.pdf',
      new File(['document'], 'identity.pdf', { type: 'application/pdf' }),
    ))
      .rejects.toMatchObject({
        code: 'CORS_OR_CONFIGURATION',
        retryable: false,
      })
  })

  it('retries transient storage status codes with bounded delay', async () => {
    const instances = [503, 200].map((status) => ({
      upload: {},
      open: jest.fn(),
      setRequestHeader: jest.fn(),
      send: jest.fn(),
      status,
      responseText: '',
      statusText: '',
      onload: null as ((event: ProgressEvent) => void) | null,
      onerror: null as ((event: ProgressEvent) => void) | null,
      onabort: null as ((event: ProgressEvent) => void) | null,
      onloadend: null as ((event: ProgressEvent) => void) | null,
      abort: jest.fn(),
    }))
    instances.forEach((xhr) => {
      xhr.send.mockImplementation(() => {
        xhr.onload?.(new ProgressEvent('load'))
      })
    })
    let index = 0
    jest.spyOn(global, 'XMLHttpRequest').mockImplementation(() => instances[index++] as unknown as XMLHttpRequest)

    await expect(uploadToSignedUrl(
      'https://storage.test/upload',
      new File(['document'], 'identity.pdf', { type: 'application/pdf' }),
      undefined,
      { retry: { maxAttempts: 2, delayMs: [0] } },
    ))
      .resolves.toBe(true)

    expect(index).toBe(2)
  })
})
