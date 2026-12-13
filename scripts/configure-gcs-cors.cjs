const fs = require('node:fs')
const path = require('node:path')
const { Storage } = require('@google-cloud/storage')
const { GoogleAuth, JWT } = require('google-auth-library')

function readRequired(name) {
  const value = String(process.env[name] || '').trim()
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

function readCredentialFile(filePath, variableName) {
  try {
    const credentials = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
      throw new Error('Credential JSON must be an object')
    }
    return credentials
  } catch {
    throw new Error(`${variableName} must point to a valid Google credential JSON file`)
  }
}

function validateCredentials(credentials, projectId) {
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
    throw new Error('Google credentials must be a JSON object')
  }
  const credentialProjectId = String(credentials.project_id || '').trim()
  if (credentialProjectId && credentialProjectId !== projectId) {
    throw new Error('GCP credential project_id does not match GCP_PROJECT_ID')
  }
  return credentials
}

function createServiceAccountClient(projectId, credentials) {
  const validated = validateCredentials(credentials, projectId)
  if (validated.type && validated.type !== 'service_account') {
    throw new Error('GCP credentials must be a service account JSON object')
  }
  const email = String(validated.client_email || '').trim()
  const key = typeof validated.private_key === 'string' ? validated.private_key : ''
  const keyId = String(validated.private_key_id || '').trim()
  if (!email || !key) {
    throw new Error('GCP service account JSON is missing client_email or private_key')
  }
  return new JWT({
    projectId,
    email,
    key,
    ...(keyId ? { keyId } : {}),
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  })
}

function getAuthClient(projectId) {
  const googleCredentials = String(process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim()
  if (googleCredentials) {
    if (!fs.existsSync(googleCredentials)) throw new Error('GOOGLE_APPLICATION_CREDENTIALS points to a missing file')
    const credentials = readCredentialFile(googleCredentials, 'GOOGLE_APPLICATION_CREDENTIALS')
    validateCredentials(credentials, projectId)
    return new GoogleAuth({ projectId })
  }

  const keyPath = String(process.env.GCP_SERVICE_ACCOUNT_KEY_PATH || '').trim()
  if (keyPath) {
    if (!fs.existsSync(keyPath)) throw new Error('GCP_SERVICE_ACCOUNT_KEY_PATH points to a missing file')
    return createServiceAccountClient(
      projectId,
      readCredentialFile(keyPath, 'GCP_SERVICE_ACCOUNT_KEY_PATH'),
    )
  }

  const inlineJson = String(process.env.GCP_SERVICE_ACCOUNT_JSON || '').trim()
  if (inlineJson) {
    let credentials
    try {
      credentials = JSON.parse(inlineJson)
    } catch {
      throw new Error('GCP_SERVICE_ACCOUNT_JSON must contain valid JSON')
    }
    return createServiceAccountClient(projectId, credentials)
  }

  return new GoogleAuth({ projectId })
}

async function main() {
  const projectId = readRequired('GCP_PROJECT_ID')
  const bucketName = readRequired('GCP_STORAGE_BUCKET')
  const corsFile = path.join(__dirname, 'gcs-cors.json')
  const cors = JSON.parse(fs.readFileSync(corsFile, 'utf8'))
  const storage = new Storage({ projectId, authClient: getAuthClient(projectId) })
  await storage.bucket(bucketName).setCorsConfiguration(cors)
  console.log(`Applied GCS CORS configuration to ${bucketName}`)
}

main().catch((error) => {
  console.error('Failed to apply GCS CORS configuration:', error instanceof Error ? error.message : 'Unknown error')
  process.exitCode = 1
})
