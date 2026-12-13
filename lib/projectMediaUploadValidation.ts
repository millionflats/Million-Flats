const IMAGE_FORMATS: Record<string, readonly string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/jpg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'image/avif': ['avif'],
}

const FLOOR_PLAN_FORMATS: Record<string, readonly string[]> = {
  ...IMAGE_FORMATS,
  'image/svg+xml': ['svg'],
  'application/pdf': ['pdf'],
}

export const DEFAULT_PROJECT_MEDIA_MAX_SIZE_BYTES = 100 * 1024 * 1024

function isFloorPlanCategory(category: string) {
  return ['floor_plan', 'floor_plans'].includes(
    String(category || '').trim().toLowerCase().replace(/-/g, '_'),
  )
}

function extensionOf(fileName: string) {
  const index = fileName.lastIndexOf('.')
  return index < 0 ? '' : fileName.slice(index + 1).trim().toLowerCase()
}

function readAscii(bytes: Uint8Array, start: number, end: number) {
  return String.fromCharCode(...bytes.slice(start, end))
}

function sniffMediaType(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 8
    && bytes[0] === 0x89
    && readAscii(bytes, 1, 4) === 'PNG'
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (
    bytes.length >= 12
    && readAscii(bytes, 0, 4) === 'RIFF'
    && readAscii(bytes, 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  if (
    bytes.length >= 12
    && readAscii(bytes, 4, 8) === 'ftyp'
    && ['avif', 'avis'].includes(readAscii(bytes, 8, 12))
  ) {
    return 'image/avif'
  }
  if (bytes.length >= 5 && readAscii(bytes, 0, 5) === '%PDF-') {
    return 'application/pdf'
  }

  const text = new TextDecoder().decode(bytes.slice(0, 2048))
  if (
    /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!doctype\s+svg[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>)/i.test(text)
  ) {
    return 'image/svg+xml'
  }
  return null
}

function canonicalMimeType(mimeType: string) {
  return mimeType.toLowerCase() === 'image/jpg' ? 'image/jpeg' : mimeType.toLowerCase()
}

async function readFilePrefix(file: File, length: number) {
  const prefix = file.slice(0, length)
  if (typeof prefix.arrayBuffer === 'function') return prefix.arrayBuffer()
  if (typeof FileReader === 'undefined') throw new Error('File reading is unavailable.')

  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error || new Error('File reading failed.'))
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result)
      else reject(new Error('File reading returned an invalid result.'))
    }
    reader.readAsArrayBuffer(prefix)
  })
}

export async function validateProjectMediaFile(
  file: File,
  category: string,
  maxSizeBytes = DEFAULT_PROJECT_MEDIA_MAX_SIZE_BYTES,
) {
  if (!file || file.size <= 0) {
    throw new Error('The selected file is empty.')
  }
  if (file.size > maxSizeBytes) {
    throw new Error(`File exceeds the maximum size of ${Math.floor(maxSizeBytes / 1024 / 1024)}MB.`)
  }

  const allowedFormats = isFloorPlanCategory(category) ? FLOOR_PLAN_FORMATS : IMAGE_FORMATS
  const declaredType = canonicalMimeType(String(file.type || '').trim())
  const extension = extensionOf(file.name)
  const allowedExtensions = allowedFormats[declaredType]
  if (!allowedExtensions || !allowedExtensions.includes(extension)) {
    const accepted = Object.values(allowedFormats).flat().filter((value, index, list) => list.indexOf(value) === index)
    throw new Error(`Unsupported file format. Accepted extensions: ${accepted.join(', ')}.`)
  }

  let detectedType: string | null
  try {
    detectedType = sniffMediaType(new Uint8Array(await readFilePrefix(file, 2048)))
  } catch {
    throw new Error('The selected file could not be read.')
  }

  if (!detectedType || canonicalMimeType(detectedType) !== declaredType) {
    throw new Error('The file contents do not match the selected file type.')
  }

  return detectedType
}
