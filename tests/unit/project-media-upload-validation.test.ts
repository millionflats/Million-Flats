import { describe, expect, it } from '@jest/globals'
import { validateProjectMediaFile } from '@/lib/projectMediaUploadValidation'

function pngFile(name = 'hero.png') {
  return new File([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
  ], name, { type: 'image/png' })
}

describe('project media upload validation', () => {
  it('accepts files whose declared type, extension, and contents agree', async () => {
    await expect(validateProjectMediaFile(pngFile(), 'hero')).resolves.toBe('image/png')
    await expect(validateProjectMediaFile(
      new File([new Uint8Array([0xff, 0xd8, 0xff, 0x00])], 'plan.jpg', { type: 'image/jpeg' }),
      'floor_plan',
    )).resolves.toBe('image/jpeg')
    await expect(validateProjectMediaFile(
      new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])], 'plan.pdf', { type: 'application/pdf' }),
      'FLOOR_PLANS',
    )).resolves.toBe('application/pdf')
  })

  it('rejects empty, unsupported, mismatched, unreadable-format, and oversized files', async () => {
    await expect(validateProjectMediaFile(
      new File([], 'empty.png', { type: 'image/png' }),
      'hero',
    )).rejects.toThrow('empty')
    await expect(validateProjectMediaFile(
      new File(['not an image'], 'bad.gif', { type: 'image/gif' }),
      'hero',
    )).rejects.toThrow('Unsupported file format')
    await expect(validateProjectMediaFile(
      new File(['not png'], 'bad.png', { type: 'image/png' }),
      'hero',
    )).rejects.toThrow('contents do not match')
    await expect(validateProjectMediaFile(pngFile(), 'hero', 1))
      .rejects.toThrow('maximum size')
    await expect(validateProjectMediaFile(
      new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'plan.pdf', { type: 'application/pdf' }),
      'hero',
    )).rejects.toThrow('Unsupported file format')
  })
})
