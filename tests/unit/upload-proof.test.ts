import { afterEach, describe, expect, it } from '@jest/globals'
import { signUploadProof, verifyUploadProof } from '@/lib/upload-proof'

const originalSecret = process.env.UPLOAD_PROOF_SECRET

describe('upload proof', () => {
  afterEach(() => {
    if (originalSecret === undefined) delete process.env.UPLOAD_PROOF_SECRET
    else process.env.UPLOAD_PROOF_SECRET = originalSecret
  })

  it('accepts a proof only for the exact signed upload context', () => {
    process.env.UPLOAD_PROOF_SECRET = 'test-upload-proof-secret'
    const payload = {
      uploadId: '11111111-1111-4111-8111-111111111111',
      identityId: 'agent-1',
      key: 'private/agents/agent-1/documents/GOVERNMENT_ID/file.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }
    const proof = signUploadProof(payload)

    expect(verifyUploadProof(proof, payload)).toBe(true)
    expect(verifyUploadProof(proof, { ...payload, sizeBytes: 2048 })).toBe(false)
    expect(verifyUploadProof(`${proof}tampered`, payload)).toBe(false)
  })

  it('rejects an expired proof', () => {
    process.env.UPLOAD_PROOF_SECRET = 'test-upload-proof-secret'
    const payload = {
      uploadId: '11111111-1111-4111-8111-111111111111',
      identityId: 'agent-1',
      key: 'private/agents/agent-1/documents/GOVERNMENT_ID/file.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
    }

    expect(verifyUploadProof(signUploadProof(payload), payload)).toBe(false)
  })
})
