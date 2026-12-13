import crypto from 'node:crypto'

export type UploadProofPayload = {
  uploadId: string
  identityId: string
  key: string
  mimeType: string
  sizeBytes: number
  expiresAt: string
}

function getProofSecret() {
  const secret = String(process.env.UPLOAD_PROOF_SECRET || process.env.NEXTAUTH_SECRET || process.env.JWT_SECRET || '').trim()
  if (!secret) throw new Error('Missing upload proof secret')
  return secret
}

function encode(value: string) {
  return Buffer.from(value, 'utf8').toString('base64url')
}

function decode(value: string) {
  return Buffer.from(value, 'base64url').toString('utf8')
}

function canonicalPayload(payload: UploadProofPayload) {
  return JSON.stringify({
    uploadId: payload.uploadId,
    identityId: payload.identityId,
    key: payload.key,
    mimeType: payload.mimeType,
    sizeBytes: payload.sizeBytes,
    expiresAt: payload.expiresAt,
  })
}

export function signUploadProof(payload: UploadProofPayload) {
  const encodedPayload = encode(canonicalPayload(payload))
  const signature = crypto.createHmac('sha256', getProofSecret()).update(encodedPayload).digest('base64url')
  return `${encodedPayload}.${signature}`
}

export function verifyUploadProof(proof: string, expected: UploadProofPayload) {
  try {
    const [encodedPayload, signature] = String(proof || '').split('.')
    if (!encodedPayload || !signature) return false
    const expectedSignature = crypto.createHmac('sha256', getProofSecret()).update(encodedPayload).digest('base64url')
    const signatureBuffer = Buffer.from(signature)
    const expectedBuffer = Buffer.from(expectedSignature)
    if (signatureBuffer.length !== expectedBuffer.length
      || !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)) return false

    const payload = JSON.parse(decode(encodedPayload)) as UploadProofPayload
    if (payload.uploadId !== expected.uploadId
      || payload.identityId !== expected.identityId
      || payload.key !== expected.key
      || payload.mimeType !== expected.mimeType
      || payload.sizeBytes !== expected.sizeBytes
      || payload.expiresAt !== expected.expiresAt) return false

    return new Date(payload.expiresAt).getTime() > Date.now()
  } catch {
    return false
  }
}
