const fs = require('node:fs')
const path = require('node:path')
const { Storage } = require('@google-cloud/storage')

function readRequired(name) {
  const value = String(process.env[name] || '').trim()
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

function getCredentials() {
  const googleCredentials = String(process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim()
  if (googleCredentials) {
    if (!fs.existsSync(googleCredentials)) throw new Error('GOOGLE_APPLICATION_CREDENTIALS points to a missing file')
    return { keyFilename: googleCredentials }
  }

  const keyPath = String(process.env.GCP_SERVICE_ACCOUNT_KEY_PATH || '').trim()
  if (keyPath) {
    if (!fs.existsSync(keyPath)) throw new Error('GCP_SERVICE_ACCOUNT_KEY_PATH points to a missing file')
    return { keyFilename: keyPath }
  }

  const inlineJson = String(process.env.GCP_SERVICE_ACCOUNT_JSON || '').trim()
  if (inlineJson) {
    const credentials = JSON.parse(inlineJson)
    const credentialProjectId = String(credentials.project_id || '').trim()
    if (credentialProjectId && credentialProjectId !== readRequired('GCP_PROJECT_ID')) {
      throw new Error('GCP service account project_id does not match GCP_PROJECT_ID')
    }
    return { credentials }
  }

  return {}
}

async function main() {
  const projectId = readRequired('GCP_PROJECT_ID')
  const bucketName = readRequired('GCP_STORAGE_BUCKET')
  const corsFile = path.join(__dirname, 'gcs-cors.json')
  const cors = JSON.parse(fs.readFileSync(corsFile, 'utf8'))
  const storage = new Storage({ projectId, ...getCredentials() })
  await storage.bucket(bucketName).setCorsConfiguration(cors)
  console.log(`Applied GCS CORS configuration to ${bucketName}`)
}

main().catch((error) => {
  console.error('Failed to apply GCS CORS configuration:', error instanceof Error ? error.message : 'Unknown error')
  process.exitCode = 1
})
