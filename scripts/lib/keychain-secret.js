/**
 * The Astrid OAuth client secret from the macOS Keychain (ADEV-643).
 *
 * A fallback, never an override: an env var (CI, GitHub environments) or a
 * `.env.local` line always wins, and this runs only when neither set the
 * secret. Store it once per machine, typing it at the prompt so it never
 * reaches shell history:
 *
 *   security add-generic-password -U -a "$USER" -s astrid-oauth-client-secret -w
 *
 * Plain CommonJS so both `scripts/lib/load-env.ts` (via tsx) and
 * `mcp/astrid-mcp-launch.js` (plain node) can load it. The value is never
 * logged: lookups that fail return null and the caller reports the variable
 * as missing by name.
 */

const { execFileSync } = require('child_process')

const KEYCHAIN_SERVICE = 'astrid-oauth-client-secret'
const SECRET_VAR = 'ASTRID_OAUTH_CLIENT_SECRET'

/**
 * @param {string} service Keychain item name (`-s`).
 * @param {{ platform?: string, exec?: typeof execFileSync }} [options]
 * @returns {string | null} the stored value, or null when absent, unreadable or not macOS.
 */
function readKeychainSecret(service = KEYCHAIN_SERVICE, options = {}) {
  const platform = options.platform ?? process.platform
  const exec = options.exec ?? execFileSync
  if (platform !== 'darwin') return null
  try {
    const value = String(
      exec('security', ['find-generic-password', '-s', service, '-w'], {
        encoding: 'utf8',
        // stderr names the missing item; keep it off the console either way.
        stdio: ['ignore', 'pipe', 'ignore'],
        // An unattended job behind a locked Keychain would otherwise wait on a dialog.
        timeout: 5000,
      }),
    ).trim()
    return value || null
  } catch {
    return null
  }
}

/**
 * Fill ASTRID_OAUTH_CLIENT_SECRET from Keychain when nothing else set it.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ platform?: string, exec?: typeof execFileSync }} [options]
 * @returns {'env' | 'keychain' | 'missing'} where the secret came from.
 */
function fillOAuthSecretFromKeychain(env = process.env, options = {}) {
  if (env[SECRET_VAR]) return 'env'
  const value = readKeychainSecret(KEYCHAIN_SERVICE, options)
  if (!value) return 'missing'
  env[SECRET_VAR] = value
  return 'keychain'
}

module.exports = { KEYCHAIN_SERVICE, readKeychainSecret, fillOAuthSecretFromKeychain }
