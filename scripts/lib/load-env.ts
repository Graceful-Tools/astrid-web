/**
 * Shared env loader for repo scripts.
 *
 * Why this exists: scripts used to call dotenv's `config()` with an explicit
 * path to `.env.local` and no `override` flag, which does NOT overwrite
 * variables already present in process.env. A stale
 * `export ASTRID_OAUTH_CLIENT_SECRET=...` in a developer's ~/.zshrc therefore
 * silently beat the correct value in .env.local, and every OAuth script failed
 * with `invalid_client` while the same request succeeded via curl.
 *
 * `.env.local` is the source of truth on a developer machine, so it must win.
 * This is safe in CI and on Vercel: `.env.local` is gitignored and absent
 * there, so nothing is loaded and the platform's injected env is untouched.
 */

import dotenv from 'dotenv'
import fs from 'fs'
import path from 'path'
import { fillAscFromEnvFile } from './asc-env-file'
import { fillOAuthSecretFromKeychain } from './keychain-secret'
import { nameScriptRequests } from './script-user-agent'

export interface LoadScriptEnvOptions {
  /** Directory to look for .env.local in. Defaults to process.cwd(). */
  cwd?: string
  /** Test seam for the Keychain fallback (ADEV-643). */
  keychain?: Parameters<typeof fillOAuthSecretFromKeychain>[1]
}

export interface LoadScriptEnvResult {
  /** Absolute path that was loaded, or null when no .env.local exists. */
  path: string | null
  /** Names of variables whose inherited shell value was replaced. */
  overridden: string[]
}

/**
 * Load .env.local into process.env, letting the file win over inherited
 * shell exports. Returns which variables were overridden so callers can
 * surface surprising shadowing.
 */
export function loadScriptEnv(options: LoadScriptEnvOptions = {}): LoadScriptEnvResult {
  const result = loadEnvFiles(options)
  // ADEV-1425: name this script in its API calls. Last, because the env files may set the origin,
  // and not under tests, which replace fetch themselves.
  if (process.env.NODE_ENV !== 'test') nameScriptRequests()
  return result
}

function loadEnvFiles(options: LoadScriptEnvOptions): LoadScriptEnvResult {
  const cwd = options.cwd ?? process.cwd()
  const envPath = path.resolve(cwd, '.env.local')

  if (!fs.existsSync(envPath)) {
    // A worktree without its own .env.local still finds the App Store Connect
    // key. Inert in CI and on Vercel, where ASC_ENV_FILE is not set.
    fillAscFromEnvFile()
    return { path: null, overridden: [] }
  }

  // Parse first so we can report which inherited values we are about to shadow.
  const parsed = dotenv.parse(fs.readFileSync(envPath))
  const overridden = Object.keys(parsed).filter(
    key => process.env[key] !== undefined && process.env[key] !== parsed[key],
  )

  // `quiet`: dotenv 17 prints a "◇ injected env (n) from .env.local" tip to
  // STDOUT, ahead of whatever the script prints. Any script whose stdout is
  // parsed — `ready-tasks.ts --json` piped into a claim, the loop's queue
  // status — then fails on the first character. CI has no .env.local, so the
  // one place this bit was a developer machine, which is where the scheduled
  // loop runs (2026-09-20: `LANES: not read — Unexpected token '◇'`).
  dotenv.config({ path: envPath, override: true, quiet: true })

  // ADEV-643: with the secret's line removed from .env.local, read it from the
  // macOS Keychain. An env var or .env.local value always wins. Under tests (NODE_ENV=test)
  // only an injected reader is used, so no test touches the real Keychain.
  if (options.keychain || process.env.NODE_ENV !== 'test') {
    fillOAuthSecretFromKeychain(process.env, options.keychain)
  }

  // App Store Connect key from the file named by ASC_ENV_FILE, for the names
  // .env.local left unset: one copy per machine, shared with astrid-ios.
  fillAscFromEnvFile()

  return { path: envPath, overridden }
}
