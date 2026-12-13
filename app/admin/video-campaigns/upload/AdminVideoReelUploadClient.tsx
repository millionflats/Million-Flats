'use client'

import Link from 'next/link'
import { useRef, useState } from 'react'
import { ArrowLeft, CircleAlert, Film, LoaderCircle, UploadCloud } from 'lucide-react'
import { UploadClientError, uploadToSignedUrl } from '@/lib/upload-client'

type VideoMimeType = 'video/mp4' | 'video/webm'
type UploadStage = 'idle' | 'preparing' | 'uploading' | 'finalizing'

type UploadResponse = {
  reelId: string
  uploadUrl: string
  expiresInSeconds: number
}

class UploadRequestError extends Error {
  constructor(message: string, readonly status: number, readonly reelId?: string) {
    super(message)
    this.name = 'UploadRequestError'
  }
}

function videoContentType(file: File): VideoMimeType | null {
  const extension = file.name.toLowerCase().split('.').pop()
  const extensionType = extension === 'mp4' ? 'video/mp4' : extension === 'webm' ? 'video/webm' : null
  const fileType = file.type.trim().toLowerCase()

  if (!fileType || fileType === 'application/octet-stream') return extensionType
  return fileType === extensionType ? extensionType : null
}

function formatBytes(bytes: number) {
  const mebibytes = bytes / (1024 * 1024)
  return `${mebibytes >= 10 ? Math.round(mebibytes) : mebibytes.toFixed(1)} MiB`
}

async function parseResponse<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => null) as ({ error?: string; reelId?: string } & T) | null
  if (!response.ok) {
    throw new UploadRequestError(
      payload?.error || 'The request could not be completed.',
      response.status,
      typeof payload?.reelId === 'string' ? payload.reelId : undefined,
    )
  }
  if (!payload || typeof payload !== 'object') {
    throw new Error('The server returned an invalid response.')
  }
  return payload
}

export default function AdminVideoReelUploadClient({ maxUploadSizeBytes }: { maxUploadSizeBytes: number }) {
  const [title, setTitle] = useState('')
  const [caption, setCaption] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [stage, setStage] = useState<UploadStage>('idle')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [finalizeReelId, setFinalizeReelId] = useState<string | null>(null)
  const uploadIdRef = useRef<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const busy = stage !== 'idle'

  const finalizeUpload = async (reelId: string) => {
    setStage('finalizing')
    const response = await fetch(`/api/admin/video-reels/${encodeURIComponent(reelId)}/finalize`, {
      method: 'POST',
    })
    await parseResponse<{ success: true; status: 'PENDING_REVIEW'; durationMs: number }>(response)
    setSubmitted(true)
    setFinalizeReelId(null)
  }

  const uploadFile = async () => {
    if (!file) throw new Error('Choose an MP4 or WebM video to upload.')
    const contentType = videoContentType(file)
    if (!contentType) throw new Error('Choose a valid MP4 or WebM video file.')
    if (file.size < 1) throw new Error('The selected video is empty.')
    if (file.size > maxUploadSizeBytes) {
      throw new Error(`Video exceeds the ${formatBytes(maxUploadSizeBytes)} limit.`)
    }

    const uploadId = uploadIdRef.current || crypto.randomUUID()
    uploadIdRef.current = uploadId

    setStage('preparing')
    const uploadViaServer = async () => {
      const form = new FormData()
      form.append('uploadId', uploadId)
      form.append('title', title.trim())
      form.append('caption', caption.trim())
      form.append('file', file)
      setStage('uploading')
      const response = await fetch('/api/admin/video-reels/uploads/server', {
        method: 'POST',
        body: form,
      })
      const result = await parseResponse<{
        reelId: string
        status: 'PENDING_REVIEW'
        durationMs: number
      }>(response)
      setSubmitted(true)
      setFinalizeReelId(null)
      return result
    }

    let presign: UploadResponse
    try {
      const presignResponse = await fetch('/api/admin/video-reels/uploads/presign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadId,
          title: title.trim(),
          caption: caption.trim() || undefined,
          contentType,
          sizeBytes: file.size,
        }),
      })
      presign = await parseResponse<UploadResponse>(presignResponse)
    } catch (error) {
      if (error instanceof UploadRequestError && error.status === 503) {
        await uploadViaServer()
        return
      }
      throw error
    }

    setProgress(0)
    setStage('uploading')
    try {
      await uploadToSignedUrl(presign.uploadUrl, file, setProgress)
    } catch (error) {
      if (error instanceof UploadClientError
        && (error.code === 'CORS_OR_CONFIGURATION' || error.code === 'NETWORK')) {
        await uploadViaServer()
        return
      }
      throw error
    }
    setFinalizeReelId(presign.reelId)
    await finalizeUpload(presign.reelId)
  }

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || submitted) return

    setError('')
    try {
      if (finalizeReelId) {
        await finalizeUpload(finalizeReelId)
      } else {
        await uploadFile()
      }
    } catch (uploadError) {
      if (uploadError instanceof UploadRequestError && uploadError.reelId) {
        setFinalizeReelId(uploadError.reelId)
      }
      if (uploadError instanceof UploadRequestError
        && [400, 403, 404, 409, 410].includes(uploadError.status)) {
        setFinalizeReelId(null)
        uploadIdRef.current = null
      }
      setError(uploadError instanceof Error ? uploadError.message : 'The video upload failed. Please retry.')
    } finally {
      setStage('idle')
    }
  }

  const startOver = () => {
    setError('')
    setProgress(0)
    setFinalizeReelId(null)
    uploadIdRef.current = null
    setFile(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  if (submitted) {
    return (
      <main className="min-h-full p-4 text-slate-100 sm:p-6">
        <section className="mx-auto max-w-2xl rounded-2xl border border-emerald-400/25 bg-emerald-500/10 p-6 sm:p-8">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-300">
            <Film className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-2xl font-semibold text-white">Reel submitted for creative review</h1>
          <p className="mt-2 text-sm leading-6 text-emerald-100/80">
            The video was verified and added to the Phase 2 review queue. It will not appear on the website until it is approved.
          </p>
          <Link
            href="/admin/video-campaigns"
            className="mt-6 inline-flex min-h-11 items-center justify-center rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-500"
          >
            Continue to Phase 2 review
          </Link>
        </section>
      </main>
    )
  }

  return (
    <main className="min-h-full p-4 text-slate-100 sm:p-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <Link
          href="/admin/video-campaigns"
          className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-slate-300 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Phase 2 management
        </Link>

        <header>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-amber-300">Phase 1 · Media inventory</p>
          <h1 className="mt-1 text-2xl font-semibold text-white sm:text-3xl">Upload a platform reel</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-300">
            Upload a MillionFlats-owned video for review. Approved reels can enter organic rotation; this upload does not create a paid campaign.
          </p>
        </header>

        <ol className="grid gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-xs text-slate-300 sm:grid-cols-3">
          <li><span className="font-semibold text-amber-200">1. Upload</span><br />Send the video to private storage.</li>
          <li><span className="font-semibold text-amber-200">2. Verify</span><br />The server checks format, size, and duration.</li>
          <li><span className="font-semibold text-amber-200">3. Review</span><br />An admin approves or rejects it in Phase 2.</li>
        </ol>

        {error ? (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 p-4 text-sm text-rose-100">
            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-5 rounded-2xl border border-white/10 bg-white/[0.04] p-5 shadow-sm sm:p-6">
          <label className="block text-sm font-medium text-slate-200">
            Reel title
            <input
              required
              maxLength={120}
              value={title}
              disabled={busy || Boolean(finalizeReelId)}
              onChange={(event) => {
                uploadIdRef.current = null
                setTitle(event.target.value)
              }}
              className="mt-2 min-h-11 w-full rounded-xl border border-white/15 bg-[#080e1a] px-3 text-white outline-none focus:border-amber-300/70 disabled:opacity-60"
              placeholder="Give this reel a clear title"
            />
          </label>

          <label className="block text-sm font-medium text-slate-200">
            Caption <span className="font-normal text-slate-400">(optional)</span>
            <textarea
              maxLength={2000}
              rows={3}
              value={caption}
              disabled={busy || Boolean(finalizeReelId)}
              onChange={(event) => {
                uploadIdRef.current = null
                setCaption(event.target.value)
              }}
              className="mt-2 w-full resize-y rounded-xl border border-white/15 bg-[#080e1a] px-3 py-2.5 text-white outline-none focus:border-amber-300/70 disabled:opacity-60"
              placeholder="Add context for the review team"
            />
            <span className="mt-1 block text-right text-xs text-slate-500">{caption.length}/2000</span>
          </label>

          <div>
            <label htmlFor="admin-reel-file" className="block text-sm font-medium text-slate-200">Video file</label>
            <input
              ref={fileInputRef}
              id="admin-reel-file"
              type="file"
              accept="video/mp4,video/webm,.mp4,.webm"
              disabled={busy || Boolean(finalizeReelId)}
              onChange={(event) => {
                const nextFile = event.target.files?.[0] || null
                setFile(nextFile)
                uploadIdRef.current = null
                setError('')
              }}
              className="mt-2 block w-full rounded-xl border border-white/15 bg-[#080e1a] p-3 text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-white/10 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-white hover:file:bg-white/15 disabled:opacity-60"
            />
            <p className="mt-2 text-xs leading-5 text-slate-400">
              MP4 or WebM · up to {formatBytes(maxUploadSizeBytes)} · maximum duration 60 seconds
            </p>
            {file ? (
              <p className="mt-1 break-all text-xs text-slate-300">
                Selected: {file.name} · {formatBytes(file.size)}
              </p>
            ) : null}
          </div>

          {stage === 'uploading' ? (
            <div>
              <div className="mb-1 flex justify-between text-xs text-slate-300">
                <span>Uploading video</span><span>{progress}%</span>
              </div>
              <div
                role="progressbar"
                aria-label="Video upload progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress}
                className="h-2 overflow-hidden rounded-full bg-white/10"
              >
                <div className="h-full rounded-full bg-amber-300 transition-[width]" style={{ width: `${progress}%` }} />
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              disabled={busy || (!file && !finalizeReelId) || !title.trim()}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-amber-400 px-5 text-sm font-semibold text-slate-950 hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
              {stage === 'preparing' ? 'Preparing upload…'
                : stage === 'uploading' ? 'Uploading…'
                  : stage === 'finalizing' ? 'Verifying video…'
                    : finalizeReelId ? 'Retry video verification'
                      : 'Upload and submit for review'}
            </button>
            {finalizeReelId ? (
              <button
                type="button"
                onClick={startOver}
                disabled={busy}
                className="min-h-11 rounded-xl border border-white/15 px-4 text-sm font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50"
              >
                Start a new upload
              </button>
            ) : null}
          </div>
          <p className="text-xs leading-5 text-slate-400">
            Uploads remain private until they pass server verification and are approved in Phase 2.
          </p>
        </form>
      </div>
    </main>
  )
}
