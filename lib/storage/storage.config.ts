import fs from 'node:fs'

export type GcsServiceAccountCredentials = {
  clientEmail: string
  privateKey: string
  privateKeyId?: string
}

export type GcsStorageConfig = {
  projectId: string
  bucket: string
  serviceAccountCredentials?: GcsServiceAccountCredentials
}

function readRequired(name: string): string {
  const value = String(process.env[name] || '').trim()
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function readCredentialFile(filePath: string, variableName: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown
  } catch {
    throw new Error(`${variableName} must point to a valid Google credential JSON file`)
  }
}

function validateCredentialProject(credentials: Record<string, unknown>, projectId: string) {
  const credentialProjectId = String(credentials.project_id || '').trim()
  if (credentialProjectId && credentialProjectId !== projectId) {
    throw new Error('GCP credential project_id does not match GCP_PROJECT_ID')
  }
}

function parseServiceAccountCredentials(value: unknown, projectId: string): GcsServiceAccountCredentials {
  if (!isRecord(value)) throw new Error('GCP credentials must be a JSON object')
  if (value.type && value.type !== 'service_account') {
    throw new Error('GCP credentials must be a service account JSON object')
  }
  validateCredentialProject(value, projectId)

  const clientEmail = String(value.client_email || '').trim()
  const privateKey = typeof value.private_key === 'string' ? value.private_key : ''
  const privateKeyId = String(value.private_key_id || '').trim()
  if (!clientEmail || !privateKey) {
    throw new Error('GCP service account JSON is missing client_email or private_key')
  }

  return {
    clientEmail,
    privateKey,
    ...(privateKeyId ? { privateKeyId } : {}),
  }
}

export function getGcsStorageConfig(): GcsStorageConfig {
  const projectId = readRequired('GCP_PROJECT_ID')
  const bucket = readRequired('GCP_STORAGE_BUCKET')

  const googleCredentials = String(process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim()
  if (googleCredentials) {
    if (!fs.existsSync(googleCredentials)) throw new Error('GOOGLE_APPLICATION_CREDENTIALS points to a missing file')
    const credentials = readCredentialFile(googleCredentials, 'GOOGLE_APPLICATION_CREDENTIALS')
    if (isRecord(credentials)) {
      validateCredentialProject(credentials, projectId)
    }
    return { projectId, bucket }
  }

  const keyPath = String(process.env.GCP_SERVICE_ACCOUNT_KEY_PATH || '').trim()
  if (keyPath) {
    if (!fs.existsSync(keyPath)) throw new Error('GCP_SERVICE_ACCOUNT_KEY_PATH points to a missing file')
    return {
      projectId,
      bucket,
      serviceAccountCredentials: parseServiceAccountCredentials(
        readCredentialFile(keyPath, 'GCP_SERVICE_ACCOUNT_KEY_PATH'),
        projectId,
      ),
    }
  }

  const inlineJson = String(process.env.GCP_SERVICE_ACCOUNT_JSON || '').trim()
  if (inlineJson) {
    try {
      return {
        projectId,
        bucket,
        serviceAccountCredentials: parseServiceAccountCredentials(JSON.parse(inlineJson) as unknown, projectId),
      }
    } catch (error) {
      throw new Error(`Invalid GCP_SERVICE_ACCOUNT_JSON: ${error instanceof Error ? error.message : 'unable to parse JSON'}`)
    }
  }

  return { projectId, bucket }
}
