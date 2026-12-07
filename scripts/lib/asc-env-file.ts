/**
 * App Store Connect credentials from the file named by `ASC_ENV_FILE`.
 *
 * astrid-ios already reads its key this way (scripts/lib/asc-jwt.mjs,
 * scripts/lib/asc-key.sh), and its release script refuses a credentials file
 * inside the repository. This lets the same file serve this repo's scripts
 * (`scripts/pull-user-feedback.ts`), so a machine holds the key once, outside
 * every checkout, instead of once per `.env.local`.
 *
 * A fallback, never an override: a value from an env var or a `.env.local`
 * line always wins, and only the four App Store Connect names are read,
 * whatever else the file holds. An empty value (`APPLE_ASC_KEY_ID=`) counts as
 * unset, as it does for the Keychain fallback (keychain-secret.js) and for the
 * scripts that read these names, which report an empty one as missing. An unset
 * `ASC_ENV_FILE` or an unreadable file changes nothing; the caller then reports
 * the variable as missing by name. No value is logged.
 */

import dotenv from 'dotenv'
import fs from 'fs'

export const ASC_ENV_FILE_VARS = [
  'APPLE_ASC_KEY_ID',
  'APPLE_ASC_ISSUER_ID',
  'APPLE_ASC_PRIVATE_KEY',
  'APPLE_APP_STORE_APP_ID',
] as const

/**
 * Fill the App Store Connect variables that nothing else set from `ASC_ENV_FILE`.
 * @returns the names that were filled.
 */
export function fillAscFromEnvFile(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const file = env.ASC_ENV_FILE
  if (!file) return []

  let parsed: Record<string, string>
  try {
    parsed = dotenv.parse(fs.readFileSync(file))
  } catch {
    return []
  }

  const filled: string[] = []
  for (const name of ASC_ENV_FILE_VARS) {
    if (!env[name] && parsed[name]) {
      env[name] = parsed[name]
      filled.push(name)
    }
  }
  return filled
}
