'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { UploadClientError, uploadToSignedUrl } from '@/lib/upload-client'
import { validateProjectMediaFile } from '@/lib/projectMediaUploadValidation'

export type UploadFileState = 'selected' | 'requesting' | 'authorized' | 'uploading' | 'uploaded' | 'finalizing' | 'completed' | 'validation_failed' | 'upload_failed' | 'finalization_failed'

export interface UploadFile {
  id: string
  uploadId: string
  category: string
  unitTypeId?: string
  file: File
  state: UploadFileState
  progress: number
  error?: string
  s3Key?: string
  contentType?: string
  retryable?: boolean
}

export interface UseMediaUploadOptions {
  projectId: string
  category: string
  unitTypeId?: string
  presignEndpoint?: string
  finalizeEndpoint?: string
  buildPresignBody?: (file: File, category: string, unitTypeId?: string) => Record<string, unknown>
  buildFinalizeBody?: (file: File, s3Key: string, category: string, unitTypeId?: string) => Record<string, unknown>
  onSuccess?: (media: any, s3Key: string) => void
  onError?: (fileId: string, error: string) => void
}

const MAX_CONCURRENT_UPLOADS = 3

async function getErrorDetails(response: Response, fallback: string) {
  const body = await response.json().catch(() => null)
  return {
    message: typeof body?.message === 'string' ? body.message : fallback,
    code: typeof body?.code === 'string' ? body.code : undefined,
  }
}

async function getErrorMessage(response: Response, fallback: string) {
  return (await getErrorDetails(response, fallback)).message
}

export function useMediaUpload({ projectId, category, unitTypeId, presignEndpoint, finalizeEndpoint, buildPresignBody, buildFinalizeBody, onSuccess, onError }: UseMediaUploadOptions) {
  const [files, setFiles] = useState<Map<string, UploadFile>>(new Map())
  const filesRef = useRef(files)
  const queueRef = useRef<string[]>([])
  const activeUploadsRef = useRef(0)
  const requestsRef = useRef<Map<string, AbortController>>(new Map())
  const pumpQueueRef = useRef<() => void>(() => undefined)

  useEffect(() => () => {
    queueRef.current = []
    for (const controller of requestsRef.current.values()) controller.abort()
    requestsRef.current.clear()
  }, [])

  const setFilesAndRef = useCallback((next: Map<string, UploadFile>) => {
    filesRef.current = next
    setFiles(next)
  }, [])

  const updateFile = useCallback((fileId: string, update: Partial<UploadFile>) => {
    const current = filesRef.current.get(fileId)
    if (!current) return
    const next = new Map(filesRef.current)
    next.set(fileId, { ...current, ...update })
    setFilesAndRef(next)
  }, [setFilesAndRef])

  const doFinalize = useCallback(async (
    fileId: string,
    file: File,
    uploadId: string,
    s3Key: string,
    fileCategory: string,
    contentType: string,
    controller: AbortController,
    fileUnitTypeId?: string,
  ) => {
    updateFile(fileId, { state: 'finalizing', progress: 100, error: undefined, s3Key, retryable: false })
    try {
      const body: Record<string, unknown> = buildFinalizeBody ? {
        ...buildFinalizeBody(file, s3Key, fileCategory, fileUnitTypeId),
        contentType,
      } : {
        s3Key,
        fileName: file.name,
        fileSizeBytes: file.size,
        contentType,
        category: fileCategory,
        unitTypeId: fileUnitTypeId,
      }
      if (Object.prototype.hasOwnProperty.call(body, 'mimeType')) {
        body.mimeType = contentType
      }
      const response = await fetch(finalizeEndpoint || `/api/admin/projects/${projectId}/media/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, uploadId }),
        signal: controller.signal,
      })

      if (!response.ok) {
        const details = await getErrorDetails(response, 'Media registration failed.')
        const objectMissing = response.status === 404 && details.code === 'STORAGE_OBJECT_NOT_FOUND'
        const retryable = objectMissing || response.status === 429 || response.status >= 500
        const message = objectMissing
          ? `${details.message} Please retry the file upload.`
          : retryable
            ? `${details.message} The file is uploaded; retry to finish registration.`
            : details.message
        updateFile(fileId, {
          state: objectMissing ? 'upload_failed' : 'finalization_failed',
          progress: objectMissing ? 0 : 100,
          error: message,
          retryable,
        })
        onError?.(fileId, message)
        return
      }

      const result = await response.json()
      const media = result?.uploadedMedia
        || (Array.isArray(result?.media) ? result.media[result.media.length - 1] : result?.media)
      if (!media || typeof media !== 'object') throw new Error('Media registration returned an invalid response.')
      updateFile(fileId, { state: 'completed', progress: 100, error: undefined, retryable: false })
      onSuccess?.(media, s3Key)
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return
      const message = error instanceof Error
        ? `${error.message} The file is uploaded; retry to finish registration.`
        : 'The file is uploaded, but registration could not be confirmed. Retry to finish registration.'
      updateFile(fileId, { state: 'finalization_failed', progress: 100, error: message, retryable: true })
      onError?.(fileId, message)
    }
  }, [buildFinalizeBody, finalizeEndpoint, projectId, updateFile, onSuccess, onError])

  const doUpload = useCallback(async (
    fileId: string,
    file: File,
    uploadId: string,
    fileCategory: string,
    fileUnitTypeId?: string,
  ) => {
    let stage: 'validation' | 'authorization' | 'storage' = 'validation'
    const controller = new AbortController()
    requestsRef.current.set(fileId, controller)
    try {
      updateFile(fileId, { state: 'requesting', progress: 0, error: undefined })
      const contentType = await validateProjectMediaFile(file, fileCategory)
      updateFile(fileId, { contentType })

      stage = 'authorization'
      const body = buildPresignBody ? {
        ...buildPresignBody(file, fileCategory, fileUnitTypeId),
        contentType,
      } : {
        fileName: file.name,
        fileSizeBytes: file.size,
        contentType,
        category: fileCategory,
        unitTypeId: fileUnitTypeId,
      }
      const response = await fetch(presignEndpoint || `/api/admin/projects/${projectId}/media/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, uploadId }),
        signal: controller.signal,
      })

      if (!response.ok) {
        const details = await getErrorDetails(response, 'Could not authorize this upload.')
        const retryable = response.status === 429 || response.status >= 500
        const message = details.message
        updateFile(fileId, {
          state: retryable ? 'upload_failed' : 'validation_failed',
          progress: 0,
          error: message,
          retryable,
        })
        onError?.(fileId, message)
        return
      }

      const authorization = await response.json()
      if (typeof authorization.uploadUrl !== 'string' || typeof authorization.s3Key !== 'string') {
        updateFile(fileId, {
          state: 'validation_failed',
          progress: 0,
          error: 'Upload authorization returned an invalid response.',
          retryable: false,
        })
        return
      }
      updateFile(fileId, { state: 'authorized', progress: 0, s3Key: authorization.s3Key, contentType })

      stage = 'storage'
      updateFile(fileId, { state: 'uploading', progress: 0 })
      await uploadToSignedUrl(
        authorization.uploadUrl,
        file,
        (progress) => updateFile(fileId, { progress: Math.min(99, progress) }),
        { signal: controller.signal, contentType },
      )
      updateFile(fileId, { state: 'uploaded', progress: 100, s3Key: authorization.s3Key })
      await doFinalize(fileId, file, uploadId, authorization.s3Key, fileCategory, contentType, controller, fileUnitTypeId)
    } catch (error) {
      if (
        controller.signal.aborted
        || (error instanceof UploadClientError && error.code === 'ABORTED')
        || (error instanceof DOMException && error.name === 'AbortError')
      ) return
      const message = error instanceof Error ? error.message : 'Upload failed. Please retry.'
      updateFile(fileId, {
        state: stage === 'validation' ? 'validation_failed' : 'upload_failed',
        progress: 0,
        error: message,
        retryable: stage !== 'validation',
      })
      onError?.(fileId, message)
    } finally {
      if (requestsRef.current.get(fileId) === controller) requestsRef.current.delete(fileId)
    }
  }, [buildPresignBody, presignEndpoint, projectId, updateFile, doFinalize, onError])

  const pumpQueue = useCallback(() => {
    while (activeUploadsRef.current < MAX_CONCURRENT_UPLOADS && queueRef.current.length > 0) {
      const fileId = queueRef.current.shift()!
      const entry = filesRef.current.get(fileId)
      if (!entry || entry.state !== 'selected') continue
      activeUploadsRef.current += 1
      void doUpload(fileId, entry.file, entry.uploadId, entry.category, entry.unitTypeId).finally(() => {
        activeUploadsRef.current -= 1
        pumpQueueRef.current()
      })
    }
  }, [doUpload])
  pumpQueueRef.current = pumpQueue

  const addFiles = useCallback((filesToAdd: File[], options?: { category?: string; unitTypeId?: string }) => {
    const next = new Map(filesRef.current)
    for (const file of filesToAdd) {
      const id = crypto.randomUUID()
      next.set(id, {
        id,
        uploadId: id,
        category: options?.category || category,
        unitTypeId: options?.unitTypeId || unitTypeId,
        file,
        state: 'selected',
        progress: 0,
      })
      queueRef.current.push(id)
    }
    setFilesAndRef(next)
    pumpQueue()
  }, [category, unitTypeId, setFilesAndRef, pumpQueue])

  const removeFile = useCallback((fileId: string) => {
    requestsRef.current.get(fileId)?.abort()
    requestsRef.current.delete(fileId)
    queueRef.current = queueRef.current.filter((queuedId) => queuedId !== fileId)
    const next = new Map(filesRef.current)
    next.delete(fileId)
    setFilesAndRef(next)
  }, [setFilesAndRef])

  const cancelUploads = useCallback(() => {
    queueRef.current = []
    for (const entry of filesRef.current.values()) {
      if (!['selected', 'requesting', 'authorized', 'uploading', 'uploaded', 'finalizing'].includes(entry.state)) {
        continue
      }

      const controller = requestsRef.current.get(entry.id)
      controller?.abort()
      requestsRef.current.delete(entry.id)
      const retryRegistration = Boolean(entry.s3Key && ['uploaded', 'finalizing'].includes(entry.state))
      updateFile(entry.id, {
        state: retryRegistration ? 'finalization_failed' : 'upload_failed',
        progress: retryRegistration ? 100 : 0,
        error: retryRegistration
          ? 'Upload closed before registration was confirmed. Retry to finish registration.'
          : 'Upload cancelled. Retry to continue.',
        retryable: true,
      })
    }
  }, [updateFile])

  const retryFile = useCallback((fileId: string) => {
    const entry = filesRef.current.get(fileId)
    if (
      !entry
      || entry.retryable === false
      || !['upload_failed', 'finalization_failed'].includes(entry.state)
    ) return
    if (entry.state === 'finalization_failed' && entry.s3Key) {
      const controller = new AbortController()
      requestsRef.current.set(fileId, controller)
      void doFinalize(
        fileId,
        entry.file,
        entry.uploadId,
        entry.s3Key,
        entry.category,
        entry.contentType || entry.file.type,
        controller,
        entry.unitTypeId,
      ).finally(() => {
        if (requestsRef.current.get(fileId) === controller) requestsRef.current.delete(fileId)
      })
      return
    }
    updateFile(fileId, { state: 'selected', progress: 0, error: undefined, retryable: undefined })
    queueRef.current.push(fileId)
    pumpQueue()
  }, [doFinalize, updateFile, pumpQueue])

  return { files: Array.from(files.values()), addFiles, removeFile, retryFile, cancelUploads }
}

export interface UseBrochureUploadOptions {
  projectId: string
  onSuccess?: (brochure: { id: string; fileUrl: string; fileName: string; fileSize: number }, s3Key: string) => void
  onError?: (error: string) => void
}

export function useBrochureUpload({ projectId, onSuccess, onError }: UseBrochureUploadOptions) {
  const [state, setState] = useState<UploadFileState>('selected')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string>()
  const [s3Key, setS3Key] = useState<string>()
  const fileRef = useRef<File | null>(null)

  const finalizeBrochure = useCallback(async (file: File, key: string) => {
    setState('finalizing')
    setError(undefined)
    try {
      const finalizeRes = await fetch(`/api/admin/projects/${projectId}/brochure/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ s3Key: key, fileName: file.name, fileSizeBytes: file.size }),
      })
      if (!finalizeRes.ok) throw new Error(await getErrorMessage(finalizeRes, 'Brochure registration failed.'))
      const result = await finalizeRes.json()
      if (!result?.brochure) throw new Error('Brochure registration returned an invalid response.')
      setState('completed')
      setProgress(100)
      onSuccess?.(result.brochure, key)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Brochure registration failed.'
      setState('finalization_failed')
      setError(`${message} The PDF is uploaded; retry to finish registration.`)
      onError?.(message)
    }
  }, [projectId, onSuccess, onError])

  const uploadBrochure = useCallback(async (file: File) => {
    fileRef.current = file
    try {
      if (file.type !== 'application/pdf') throw new Error('Only PDF files are allowed.')
      setState('requesting')
      setProgress(0)
      setError(undefined)
      const presignRes = await fetch(`/api/admin/projects/${projectId}/brochure/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: file.name, fileSizeBytes: file.size, contentType: file.type }),
      })
      if (!presignRes.ok) throw new Error(await getErrorMessage(presignRes, 'Could not authorize brochure upload.'))
      const presignData = await presignRes.json()
      setS3Key(presignData.s3Key)
      setState('uploading')
      await new Promise<void>((resolve, reject) => {
        const request = new XMLHttpRequest()
        request.open('PUT', presignData.uploadUrl)
        request.setRequestHeader('Content-Type', file.type)
        request.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) setProgress(Math.round((event.loaded / event.total) * 100))
        }
        request.onload = () => request.status >= 200 && request.status < 300 ? resolve() : reject(new Error('Storage upload failed. Please retry.'))
        request.onerror = () => reject(new Error('Storage upload failed. Check your connection and retry.'))
        request.send(file)
      })
      await finalizeBrochure(file, presignData.s3Key)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Brochure upload failed.'
      setState('upload_failed')
      setError(message)
      onError?.(message)
    }
  }, [projectId, finalizeBrochure, onError])

  const retry = useCallback(() => {
    if (!fileRef.current) return
    if (state === 'finalization_failed' && s3Key) {
      void finalizeBrochure(fileRef.current, s3Key)
      return
    }
    void uploadBrochure(fileRef.current)
  }, [state, s3Key, finalizeBrochure, uploadBrochure])

  const reset = useCallback(() => {
    setState('selected')
    setProgress(0)
    setError(undefined)
    setS3Key(undefined)
    fileRef.current = null
  }, [])

  return { state, progress, error, s3Key, uploadBrochure, retry, reset }
}