'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import GlobalDropdown from '@/components/ui/GlobalDropdown'
import { MediaCard } from '@/components/media/MediaCard'
import { PROPERTY_MEDIA_CATEGORIES, PROPERTY_MEDIA_CATEGORY_OPTIONS, type PropertyMediaCategory } from '@/lib/propertyMedia'
import { useAdminAction } from '@/components/admin/AdminActionProvider'
import { uploadToSignedUrl } from '@/lib/upload-client'

type Media = { id: string; category: PropertyMediaCategory; url: string; altText?: string | null; position: number; floorPlanTitle?: string | null; floorPlanBedroomCount?: number | null }

const labels = Object.fromEntries(PROPERTY_MEDIA_CATEGORY_OPTIONS.map((option) => [option.value, option.label])) as Record<PropertyMediaCategory, string>

export function PropertyMediaManager({ propertyId }: { propertyId: string }) {
  const { runAction } = useAdminAction()
  const [media, setMedia] = useState<Media[]>([])
  const [selectedCategory, setSelectedCategory] = useState<PropertyMediaCategory | null>(null)
  const [uploadCategory, setUploadCategory] = useState<PropertyMediaCategory>('EXTERIOR')
  const [floorPlanBedroomCount, setFloorPlanBedroomCount] = useState('')
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const refresh = useCallback(async () => {
    const query = selectedCategory ? `?category=${encodeURIComponent(selectedCategory)}` : ''
    const res = await fetch(`/api/admin/properties/${propertyId}/media${query}`)
    const data = await res.json()
    if (data.success) setMedia(data.media || [])
  }, [propertyId, selectedCategory])
  useEffect(() => { void refresh() }, [refresh])

  async function upload(files: FileList | null) {
    if (!files?.length) return
    setUploading(true); setError('')
    try {
      for (const file of Array.from(files)) {
        const floorPlanData = uploadCategory === 'FLOOR_PLANS' && floorPlanBedroomCount.trim() ? { floorPlanTitle: file.name, floorPlanBedroomCount: Number(floorPlanBedroomCount) } : {}
        const presign = await fetch(`/api/admin/properties/${propertyId}/media`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileName: file.name, fileSizeBytes: file.size, contentType: file.type, category: uploadCategory, ...floorPlanData }) })
        const signed = await presign.json()
        if (!presign.ok) throw new Error(signed.message || 'Unable to prepare upload')
        await uploadToSignedUrl(signed.uploadUrl, file)
        const finalize = await fetch(`/api/admin/properties/${propertyId}/media`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileName: file.name, fileSizeBytes: file.size, contentType: file.type, category: uploadCategory, s3Key: signed.s3Key, ...floorPlanData }) })
        const saved = await finalize.json()
        if (!finalize.ok) throw new Error(saved.message || 'Unable to save uploaded media')
      }
      await refresh()
    } catch (err: any) { setError(err.message || 'Upload failed. Please retry.') }
    finally { setUploading(false); if (inputRef.current) inputRef.current.value = '' }
  }

  async function updateMedia(mediaId: string, patch: Record<string, unknown>) {
    setError('')
    const response = await fetch(`/api/admin/properties/${propertyId}/media/${mediaId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })
    const data = await response.json()
    if (!response.ok) { setError(data.message || 'Unable to update media'); return }
    await refresh()
  }

  async function removeMedia(mediaId: string) {
    await runAction({
      title: 'Delete this media item?',
      description: 'This media item will be permanently removed from the property gallery.',
      confirmLabel: 'Delete Media',
      variant: 'danger',
      loadingTitle: 'Deleting Media',
      successTitle: 'Media Deleted',
      errorMessage: 'Unable to delete this media item.',
      mutation: async () => {
        const response = await fetch(`/api/admin/properties/${propertyId}/media/${mediaId}`, { method: 'DELETE' })
        const data = await response.json()
        if (!response.ok) throw new Error(data.message || 'Unable to delete media')
      },
      onSuccess: refresh,
    })
  }

  async function move(mediaId: string, direction: -1 | 1) {
    const index = media.findIndex((item) => item.id === mediaId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= media.length) return
    const next = [...media]; [next[index], next[target]] = [next[target], next[index]]
    setMedia(next)
    const response = await fetch(`/api/admin/properties/${propertyId}/media/order`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mediaIds: next.map((item) => item.id) }) })
    if (!response.ok) { setError('Unable to save media order'); await refresh() }
  }

  const filteredMedia = selectedCategory ? media.filter((item) => item.category === selectedCategory) : media

  return <section className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-5 space-y-4">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div><h2 className="text-sm font-semibold text-white/80">Property Gallery</h2><p className="mt-1 text-xs text-white/40">Upload categorized media to S3. No image URLs are used.</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <GlobalDropdown value={uploadCategory} onChange={(value) => setUploadCategory(String(value) as PropertyMediaCategory)} options={PROPERTY_MEDIA_CATEGORY_OPTIONS} appearance="admin-dark" dense showLabel={false} className="min-w-40" />
        {uploadCategory === 'FLOOR_PLANS' ? <input type="number" min="0" max="100" value={floorPlanBedroomCount} onChange={(event) => setFloorPlanBedroomCount(event.target.value)} placeholder="Bedrooms" aria-label="Floor plan bedrooms" className="h-10 w-24 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 text-xs text-white" /> : null}
        <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading} className="min-h-11 rounded-xl bg-amber-400 px-4 text-sm font-semibold text-black disabled:opacity-60">{uploading ? 'Uploading…' : 'Upload files'}</button>
      </div>
      <input ref={inputRef} className="hidden" type="file" multiple accept={uploadCategory === 'FLOOR_PLANS' ? 'image/jpeg,image/png,image/webp,image/avif,image/svg+xml,application/pdf' : 'image/jpeg,image/png,image/webp,image/avif'} onChange={(event) => void upload(event.target.files)} />
    </div>
    <div className="flex gap-2 overflow-x-auto pb-1"><button type="button" onClick={() => setSelectedCategory(null)} className={`min-h-10 whitespace-nowrap rounded-lg border px-3 text-xs font-medium ${selectedCategory === null ? 'border-amber-400/50 bg-amber-400/15 text-amber-300' : 'border-white/[0.08] text-white/55'}`}>All</button>{PROPERTY_MEDIA_CATEGORIES.map((value) => <button key={value} type="button" onClick={() => setSelectedCategory(value)} className={`min-h-10 whitespace-nowrap rounded-lg border px-3 text-xs font-medium ${value === selectedCategory ? 'border-amber-400/50 bg-amber-400/15 text-amber-300' : 'border-white/[0.08] text-white/55'}`}>{labels[value]}</button>)}</div>
    {error ? <p role="alert" className="text-sm text-red-300">{error}</p> : null}
    {filteredMedia.length === 0 ? <div className="rounded-xl border border-dashed border-white/[0.12] p-7 text-center text-sm text-white/35">No media uploaded yet.</div> : <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">{filteredMedia.map((item) => { const index = media.findIndex((candidate) => candidate.id === item.id); return <MediaCard key={item.id} media={{ id: item.id, mediaUrl: item.url, category: item.category, label: item.category === 'FLOOR_PLANS' ? `${item.floorPlanTitle || 'Floor plan'}${item.floorPlanBedroomCount !== null && item.floorPlanBedroomCount !== undefined ? ` · ${item.floorPlanBedroomCount} Bedroom` : ''}` : labels[item.category], altText: item.altText }} appearance="dark" isHero={item.category === 'COVER'} onSetAsHero={() => void updateMedia(item.id, { category: 'COVER' })} onMoveUp={index > 0 ? () => void move(item.id, -1) : undefined} onMoveDown={index < media.length - 1 ? () => void move(item.id, 1) : undefined} onDelete={() => void removeMedia(item.id)} /> })}</div>}
  </section>
}
