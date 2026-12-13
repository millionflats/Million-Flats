'use client'

import { useEffect, useState, useCallback } from 'react'
import { MediaUploadDialog } from './MediaUploadDialog'
import { useAdminAction } from '@/components/admin/AdminActionProvider'
import { MediaCard } from '@/components/media/MediaCard'
import { useMediaUpload } from '@/hooks/useMediaUpload'
import { isValidFloorPlanFile, PROJECT_FLOOR_PLAN_MAX_SIZE } from './ProjectFormSchema'

interface Media {
  id: string
  mediaUrl: string
  category: string
  label?: string
  sortOrder?: number
  s3Key?: string
  createdAt?: string
}
interface MediaCounts {
  total: number
  hero: number
  other: number
  exterior: number
  amenities: number
  lifestyle: number
  floor_plan: number
}

interface ProjectMediaManagerProps {
  projectId: string
}

interface FloorPlanAsset {
  id: string
  unitTypeId?: string | null
  unitVariantId?: string | null
  unitType?: string | null
  bedrooms?: number | null
  bathrooms?: number | null
  size?: string | null
  price?: string | null
  imageUrl?: string | null
  s3Key?: string | null
  fileName?: string | null
  mimeType?: string | null
  fileSize?: number | null
}

interface FloorPlanStatusCard {
  unitTypeId: string
  title: string
  sortOrder?: number | null
  isUploaded: boolean
  plan: FloorPlanAsset | null
}

function formatFileSize(size?: number | null) {
  if (!size || size <= 0) return 'File size unavailable'
  return size < 1024 * 1024
    ? `${Math.max(1, Math.round(size / 1024))} KB`
    : `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export function buildFloorPlanStatusCards(unitTypes: any[] = [], floorPlans: any[] = []): FloorPlanStatusCard[] {
  // Build a map of unitTypeId → floor plan using the direct unitTypeId field
  const planByUnitTypeId = new Map<string, FloorPlanAsset>()
  for (const plan of floorPlans) {
    const uid = String(plan?.unitTypeId || '').trim()
    if (uid) {
      planByUnitTypeId.set(uid, plan)
    }
  }

  return (unitTypes || []).map((unitType) => ({
    unitTypeId: unitType.id,
    title: unitType.unitType || 'Unit Type',
    sortOrder: unitType.sortOrder ?? 0,
    isUploaded: Boolean(planByUnitTypeId.get(unitType.id)),
    plan: planByUnitTypeId.get(unitType.id) || null,
  })).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)).slice(0, 2)
}

export function ProjectMediaManager({ projectId }: ProjectMediaManagerProps) {
  const { runAction } = useAdminAction()
  const [media, setMedia] = useState<Media[]>([])
  const [counts, setCounts] = useState<MediaCounts | null>(null)
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false)
  const [floorPlanCards, setFloorPlanCards] = useState<FloorPlanStatusCard[]>([])

  const loadMedia = useCallback(async () => {
    try {
      setIsLoading(true)
      const url = selectedCategory
        ? `/api/admin/projects/${projectId}/media?category=${selectedCategory}`
        : `/api/admin/projects/${projectId}/media`

      const res = await fetch(url)
      const data = await res.json()

      if (data.success) {
        setMedia(data.media || [])
        setCounts(data.counts || null)
      }
    } catch (err) {
      console.error('Failed to load media:', err)
    } finally {
      setIsLoading(false)
    }
  }, [projectId, selectedCategory])

  const loadFloorPlanCards = useCallback(async () => {
    try {
      const projectRes = await fetch(`/api/admin/projects/${projectId}`)
      const projectData = await projectRes.json()
      if (!projectData.success) return

      const unitTypes = Array.isArray(projectData.project?.unitTypes) ? projectData.project.unitTypes : []
      const floorPlans = Array.isArray(projectData.project?.floorPlans) ? projectData.project.floorPlans : []

      setFloorPlanCards(buildFloorPlanStatusCards(unitTypes, floorPlans))
    } catch (err) {
      console.error('Failed to load floor plans:', err)
    }
  }, [projectId])

  const floorPlanUploader = useMediaUpload({
    projectId,
    category: 'floor_plan',
    onSuccess: () => { void loadFloorPlanCards() },
  })

  useEffect(() => {
    void loadMedia()
    void loadFloorPlanCards()
  }, [loadMedia, loadFloorPlanCards])

  const handleDeleteMedia = async (mediaId: string) => {
    await runAction({
      title: 'Delete this image?',
      description: 'This image will be permanently removed from the project media library.',
      confirmLabel: 'Delete Image',
      variant: 'danger',
      loadingTitle: 'Deleting Image',
      successTitle: 'Image Deleted',
      errorMessage: 'Unable to delete this image.',
      mutation: async () => {
        const res = await fetch(`/api/admin/projects/${projectId}/media/${mediaId}`, { method: 'DELETE' })
        if (!res.ok) throw new Error('Unable to delete this image.')
      },
      onSuccess: async () => {
        setMedia((prev) => prev.filter((m) => m.id !== mediaId))
        await loadMedia()
      },
    })
  }

  const handleDeleteFloorPlan = async (floorPlanId: string) => {
    await runAction({
      title: 'Delete this floor plan?',
      description: 'This floor plan will be permanently removed from the project.',
      confirmLabel: 'Delete Floor Plan',
      variant: 'danger',
      loadingTitle: 'Deleting Floor Plan',
      successTitle: 'Floor Plan Deleted',
      errorMessage: 'Unable to delete this floor plan.',
      mutation: async () => {
        const res = await fetch(`/api/admin/projects/${projectId}/media/${floorPlanId}`, { method: 'DELETE' })
        if (!res.ok) throw new Error('Unable to delete this floor plan.')
      },
      onSuccess: loadFloorPlanCards,
    })
  }

  const handleSetAsHero = async (mediaId: string) => {
    try {
      const res = await fetch(`/api/admin/projects/${projectId}/media/${mediaId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: 'hero' }),
      })

      if (res.ok) {
        await loadMedia()
      }
    } catch (err) {
      console.error('Failed to set as hero:', err)
    }
  }

  const handleFloorPlanUpload = (unitTypeId: string, file: File) => {
    if (!isValidFloorPlanFile(file)) {
      void runAction({
        title: 'Unsupported floor plan file',
        description: `Choose a supported image or PDF under ${Math.round(PROJECT_FLOOR_PLAN_MAX_SIZE / 1024 / 1024)} MB.`,
        confirmLabel: 'Close',
        requiresConfirmation: false,
        mutation: async () => undefined,
      })
      return
    }
    floorPlanUploader.addFiles([file], { category: 'floor_plan', unitTypeId })
  }

  const filteredMedia = selectedCategory
    ? media.filter((m) => m.category === selectedCategory)
    : media

  const allCategories = [
    { value: null, label: 'All', icon: '📁', count: counts?.total },
    { value: 'hero', label: 'Hero', icon: '👑', count: counts?.hero },
    { value: 'other', label: 'Other', icon: '🗂️', count: counts?.other },
    { value: 'exterior', label: 'Exterior', icon: '🏘️', count: counts?.exterior },
    { value: 'amenities', label: 'Amenities', icon: '✨', count: counts?.amenities },
    { value: 'lifestyle', label: 'Lifestyle', icon: '🌟', count: counts?.lifestyle },
  ]

  const floorPlanSummary = {
    configured: 2,
    uploaded: floorPlanCards.filter((card) => card.isUploaded).length,
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-white">Media Library</h2>
          <p className="text-sm text-white/40 mt-1">
            Manage project images and media ({counts?.total || 0} total)
          </p>
        </div>
        <button
          onClick={() => setUploadDialogOpen(true)}
          className="rounded-lg bg-amber-400/20 px-4 py-2 text-sm font-medium text-amber-300 hover:bg-amber-400/30 transition"
        >
          + Upload
        </button>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-2">
        {allCategories.map((cat) => (
          <button
            key={cat.value ?? 'all'}
            onClick={() => setSelectedCategory(cat.value)}
            className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition ${
              selectedCategory === cat.value
                ? 'bg-amber-400/20 border border-amber-400/50 text-amber-300'
                : 'bg-white/[0.04] border border-white/[0.08] text-white/60 hover:bg-white/[0.08]'
            }`}
          >
            <span>{cat.icon}</span>
            <span>{cat.label}</span>
            {cat.count !== undefined && (
              <span className="text-xs opacity-60">({cat.count})</span>
            )}
          </button>
        ))}
      </div>

      {isLoading ? (
        <div className="text-center py-12">
          <p className="text-white/40">Loading media...</p>
        </div>
      ) : filteredMedia.length === 0 ? (
        <div className="text-center py-12 rounded-xl border border-white/[0.08] bg-white/[0.02]">
          <p className="text-white/40 mb-4">No media found in this category</p>
          <button
            onClick={() => setUploadDialogOpen(true)}
            className="rounded-lg bg-amber-400/20 px-4 py-2 text-sm font-medium text-amber-300 hover:bg-amber-400/30"
          >
            Upload First Image
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
          {filteredMedia.map((item) => (
            <MediaCard
              key={item.id}
              media={item}
              isHero={item.category === 'hero'}
              onDelete={() => handleDeleteMedia(item.id)}
              onSetAsHero={() => handleSetAsHero(item.id)}
            />
          ))}
        </div>
      )}

      <div className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-white">Floor Plans</h3>
            <p className="text-sm text-white/40">
              {floorPlanSummary.uploaded} / {floorPlanSummary.configured} uploaded
            </p>
          </div>
        </div>

        {floorPlanCards.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/[0.08] bg-black/10 p-6 text-sm text-white/50">
            <p>No Unit Types configured. Create a Unit Type first to upload a floor plan.</p>
            <a href="#unit-types" className="mt-4 inline-flex rounded-lg bg-amber-400/20 px-3 py-2 text-sm font-medium text-amber-300 hover:bg-amber-400/30">+ Add Unit Type</a>
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {floorPlanCards.map((card) => {
              const upload = [...floorPlanUploader.files].reverse().find((item) => item.unitTypeId === card.unitTypeId)
              const isUploading = upload && !['completed', 'upload_failed', 'validation_failed', 'finalization_failed'].includes(upload.state)
              const canRetry = upload?.retryable !== false
                && ['upload_failed', 'finalization_failed'].includes(upload?.state || '')
              const isPdf = card.plan?.mimeType === 'application/pdf' || Boolean(card.plan?.fileName?.match(/\.pdf$/i)) || Boolean(card.plan?.imageUrl?.match(/\.pdf(?:$|\?)/i))
              const atLimit = floorPlanSummary.uploaded >= floorPlanSummary.configured && !card.plan
              const status = upload?.state === 'uploading'
                ? `Uploading ${upload.progress}%`
                : upload?.state === 'finalizing'
                  ? 'Finalizing media record'
                  : upload?.state === 'requesting' || upload?.state === 'authorized'
                    ? 'Preparing upload'
                    : upload?.state === 'uploaded'
                      ? 'Upload complete'
                      : upload?.state === 'completed'
                        ? 'Uploaded'
                        : upload?.state === 'selected'
                          ? 'Queued'
                          : upload?.state === 'finalization_failed'
                            ? 'Upload complete; registration failed'
                            : upload?.state === 'validation_failed'
                              ? 'Could not prepare upload'
                              : upload?.state === 'upload_failed'
                                ? 'Storage upload failed'
                                : ''

              return (
              <div key={card.unitTypeId} className={`rounded-xl border ${isUploading ? 'border-amber-400/40' : 'border-white/[0.08]'} bg-black/10 p-4`}>
                <h4 className="mb-4 text-sm font-semibold text-white">{card.title}</h4>

                {upload && upload.state !== 'completed' ? (
                  <div className="space-y-3">
                    <div className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-3">
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <span className="min-w-0 truncate text-white/70">{upload.file.name}</span>
                        <span className={upload.error ? 'shrink-0 text-red-300' : 'shrink-0 text-amber-300'}>{status}</span>
                      </div>
                      <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
                        <div className="h-full bg-amber-400 transition-[width]" style={{ width: `${upload.progress}%` }} />
                      </div>
                      {upload.error ? <p className="mt-2 text-xs text-red-300">{upload.error}</p> : null}
                      {canRetry ? <button type="button" onClick={() => floorPlanUploader.retryFile(upload.id)} className="mt-2 text-xs text-amber-300">Retry</button> : null}
                      <button type="button" onClick={() => floorPlanUploader.removeFile(upload.id)} className="ml-3 mt-2 text-xs text-white/50">Remove</button>
                    </div>
                  </div>
                ) : card.plan ? (
                  <div className="space-y-3">
                    <div className="overflow-hidden rounded-lg border border-white/[0.08] bg-white/[0.03]">
                      {!isPdf && card.plan.imageUrl ? (
                        <img src={card.plan.imageUrl} alt={card.title} className="h-36 w-full object-contain bg-white/5" />
                      ) : (
                        <div className="flex h-36 items-center justify-center text-sm text-white/40">
                          <div className="text-center">
                            <span className="text-2xl">PDF</span>
                            <p className="mt-1 text-xs">Floor plan document</p>
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="space-y-1 text-xs text-white/60">
                      <p className="truncate">{card.plan.fileName || card.plan.imageUrl?.split('/').pop() || 'floor-plan'}</p>
                      <p>{formatFileSize(card.plan.fileSize)}</p>
                    </div>
                    <div className="flex gap-2">
                      {card.plan.imageUrl ? <a href={card.plan.imageUrl} target="_blank" rel="noreferrer" className="rounded-lg border border-white/[0.08] px-2 py-1.5 text-xs text-white/70 hover:bg-white/[0.04]">{isPdf ? 'Open PDF' : 'Preview'}</a> : null}
                      {isPdf && card.plan.imageUrl ? <a href={card.plan.imageUrl} download={card.plan.fileName || undefined} className="rounded-lg border border-white/[0.08] px-2 py-1.5 text-xs text-white/70 hover:bg-white/[0.04]">Download</a> : null}
                      <label className="cursor-pointer rounded-lg border border-amber-400/20 bg-amber-400/10 px-2 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-400/20">
                        Replace
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp,image/svg+xml,application/pdf"
                          className="hidden"
                          onChange={(event) => {
                            const file = event.target.files?.[0]
                            if (file) void handleFloorPlanUpload(card.unitTypeId, file)
                            event.target.value = ''
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => card.plan && void handleDeleteFloorPlan(card.plan.id)}
                        className="rounded-lg border border-red-400/20 bg-red-400/10 px-2 py-1.5 text-xs font-medium text-red-300 hover:bg-red-400/20"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <label className={`flex h-36 items-center justify-center rounded-lg border border-dashed border-white/[0.12] bg-white/[0.02] transition-colors ${atLimit ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-white/[0.04] hover:border-amber-400/30'}`}>
                      <div className="text-center">
                        <span className="text-sm font-semibold text-white/70">{atLimit ? 'Maximum of 2 floor plans reached' : 'Choose floor plan file'}</span>
                        {!atLimit ? <p className="mt-2 text-xs text-white/50">JPG, PNG, WebP, SVG, PDF</p> : null}
                      </div>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/svg+xml,application/pdf"
                        className="hidden"
                        disabled={atLimit}
                        onChange={(event) => {
                          const file = event.target.files?.[0]
                          if (file) void handleFloorPlanUpload(card.unitTypeId, file)
                          event.target.value = ''
                        }}
                      />
                    </label>
                  </div>
                )}
              </div>
              )
            })}
          </div>
        )}
      </div>

      <MediaUploadDialog
        projectId={projectId}
        isOpen={uploadDialogOpen}
        onClose={() => setUploadDialogOpen(false)}
        onComplete={() => {
          void loadMedia()
          void loadFloorPlanCards()
        }}
      />
    </div>
  )
}
