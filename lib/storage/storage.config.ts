import fs from 'node:fs'
import type { GoogleAuthOptions } from 'google-auth-library'

export type GcsStorageConfig = {
  projectId: string
  bucket: string
  credentialsJson?: NonNullable<GoogleAuthOptions['credentials']>
  credentialFile?: string
}

function readRequired(name: string): string {
  const value = String(process.env[name] || '').trim()
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

export function getGcsStorageConfig(): GcsStorageConfig {
  const projectId = readRequired('GCP_PROJECT_ID')
  const bucket = readRequired('GCP_STORAGE_BUCKET')

  const googleCredentials = String(process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim()
  if (googleCredentials) {
    if (!fs.existsSync(googleCredentials)) throw new Error('GOOGLE_APPLICATION_CREDENTIALS points to a missing file')
    return { projectId, bucket, credentialFile: googleCredentials }
  }

  const keyPath = String(process.env.GCP_SERVICE_ACCOUNT_KEY_PATH || '').trim()
  if (keyPath) {
    if (!fs.existsSync(keyPath)) throw new Error('GCP_SERVICE_ACCOUNT_KEY_PATH points to a missing file')
    return { projectId, bucket, credentialFile: keyPath }
  }

  const inlineJson = String(process.env.GCP_SERVICE_ACCOUNT_JSON || '').trim()
  if (inlineJson) {
    try {
      const credentials = JSON.parse(inlineJson) as GoogleAuthOptions['credentials']
      if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
        throw new Error('credential JSON must be an object')
      }
      const credentialProjectId = 'project_id' in credentials
        ? String(credentials.project_id || '').trim()
        : ''
      if (credentialProjectId && credentialProjectId !== projectId) {
        throw new Error('GCP service account project_id does not match GCP_PROJECT_ID')
      }
      return { projectId, bucket, credentialsJson: credentials }
    } catch (error) {
      throw new Error(`Invalid GCP_SERVICE_ACCOUNT_JSON: ${error instanceof Error ? error.message : 'unable to parse JSON'}`)
    }
  }

  return { projectId, bucket }
}
