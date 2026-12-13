import fs from 'node:fs'
import type { GoogleAuthOptions } from 'google-auth-library'

export type GcsStorageConfig = {
  projectId: string
  bucket: string
  credentialsJson?: NonNullable<GoogleAuthOptions['credentials']>
}

function readRequired(name: string): string {
  const value = String(process.env[name] || '').trim()
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

function readCredentialFile(filePath: string, variableName: string) {
  try {
    const credentials = JSON.parse(fs.readFileSync(filePath, 'utf8')) as GoogleAuthOptions['credentials']
    if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
      throw new Error('Credential JSON must be an object')
    }
    return credentials
  } catch {
    throw new Error(`${variableName} must point to a valid Google credential JSON file`)
  }
}

function validateCredentialProject(credentials: NonNullable<GoogleAuthOptions['credentials']>, projectId: string) {
  const credentialProjectId = 'project_id' in credentials
    ? String(credentials.project_id || '').trim()
    : ''
  if (credentialProjectId && credentialProjectId !== projectId) {
    throw new Error('GCP credential project_id does not match GCP_PROJECT_ID')
  }
  return credentials
}

export function getGcsStorageConfig(): GcsStorageConfig {
  const projectId = readRequired('GCP_PROJECT_ID')
  const bucket = readRequired('GCP_STORAGE_BUCKET')

  const googleCredentials = String(process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim()
  if (googleCredentials) {
    if (!fs.existsSync(googleCredentials)) throw new Error('GOOGLE_APPLICATION_CREDENTIALS points to a missing file')
    return {
      projectId,
      bucket,
      credentialsJson: validateCredentialProject(
        readCredentialFile(googleCredentials, 'GOOGLE_APPLICATION_CREDENTIALS'),
        projectId,
      ),
    }
  }

  const keyPath = String(process.env.GCP_SERVICE_ACCOUNT_KEY_PATH || '').trim()
  if (keyPath) {
    if (!fs.existsSync(keyPath)) throw new Error('GCP_SERVICE_ACCOUNT_KEY_PATH points to a missing file')
    return {
      projectId,
      bucket,
      credentialsJson: validateCredentialProject(
        readCredentialFile(keyPath, 'GCP_SERVICE_ACCOUNT_KEY_PATH'),
        projectId,
      ),
    }
  }

  const inlineJson = String(process.env.GCP_SERVICE_ACCOUNT_JSON || '').trim()
  if (inlineJson) {
    try {
      const credentials = JSON.parse(inlineJson) as GoogleAuthOptions['credentials']
      if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
        throw new Error('credential JSON must be an object')
      }
      return { projectId, bucket, credentialsJson: validateCredentialProject(credentials, projectId) }
    } catch (error) {
      throw new Error(`Invalid GCP_SERVICE_ACCOUNT_JSON: ${error instanceof Error ? error.message : 'unable to parse JSON'}`)
    }
  }

  return { projectId, bucket }
}
