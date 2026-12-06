/**
 * The Astrid OAuth client secret can live in the macOS Keychain instead of
 * `.env.local` (ADEV-643).
 *
 * Rotating it on 2026-12-06 (ADEV-388) meant hand-editing `.env.local` on every
 * machine. The secret-dump hook rightly blocked agents from helping, so each
 * copy was a person pasting commands. With a Keychain fallback the line can
 * come out of `.env.local`, and a rotation is one `security -U` per machine.
 *
 * An env var or a `.env.local` line always wins, so CI, GitHub environments
 * and machines on a different client are unchanged. The value is never logged.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  KEYCHAIN_SERVICE,
  fillOAuthSecretFromKeychain,
  readKeychainSecret,
} from '../../scripts/lib/keychain-secret'
import { loadScriptEnv } from '../../scripts/lib/load-env'

const VAR = 'ASTRID_OAUTH_CLIENT_SECRET'
const ROOT = path.join(__dirname, '..', '..')

describe('readKeychainSecret (ADEV-643)', () => {
  it('ADEV-643: asks the login Keychain for the named item, without a shell', () => {
    const exec = vi.fn().mockReturnValue('s3cret\n')
    expect(readKeychainSecret(KEYCHAIN_SERVICE, { platform: 'darwin', exec })).toBe('s3cret')
    expect(exec).toHaveBeenCalledWith(
      'security',
      ['find-generic-password', '-s', 'astrid-oauth-client-secret', '-w'],
      expect.objectContaining({ encoding: 'utf8' }),
    )
  })

  it('ADEV-643: is inert off macOS', () => {
    const exec = vi.fn()
    expect(readKeychainSecret(KEYCHAIN_SERVICE, { platform: 'linux', exec })).toBeNull()
    expect(exec).not.toHaveBeenCalled()
  })

  it('ADEV-643: a missing item or a failed lookup is null, never a throw', () => {
    const exec = vi.fn(() => {
      throw new Error('The specified item could not be found in the keychain.')
    })
    expect(readKeychainSecret(KEYCHAIN_SERVICE, { platform: 'darwin', exec })).toBeNull()
    expect(readKeychainSecret(KEYCHAIN_SERVICE, { platform: 'darwin', exec: vi.fn().mockReturnValue('\n') })).toBeNull()
  })
})

describe('fillOAuthSecretFromKeychain (ADEV-643)', () => {
  it('ADEV-643: fills the secret from Keychain when nothing else set it', () => {
    const env: NodeJS.ProcessEnv = {}
    const source = fillOAuthSecretFromKeychain(env, { platform: 'darwin', exec: vi.fn().mockReturnValue('from-keychain') })
    expect(source).toBe('keychain')
    expect(env[VAR]).toBe('from-keychain')
  })

  it('ADEV-643: an env var or .env.local value wins, and Keychain is not asked', () => {
    const exec = vi.fn()
    const env: NodeJS.ProcessEnv = { [VAR]: 'from-env' }
    expect(fillOAuthSecretFromKeychain(env, { platform: 'darwin', exec })).toBe('env')
    expect(env[VAR]).toBe('from-env')
    expect(exec).not.toHaveBeenCalled()
  })

  it('ADEV-643: reports missing when Keychain has nothing', () => {
    const env: NodeJS.ProcessEnv = {}
    expect(fillOAuthSecretFromKeychain(env, { platform: 'linux' })).toBe('missing')
    expect(env[VAR]).toBeUndefined()
  })
})

describe('every reader goes through the fallback (ADEV-643)', () => {
  let tmpDir: string
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'keychain-secret-'))
  })
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    delete process.env[VAR]
  })

  it('ADEV-643: loadScriptEnv fills the secret from Keychain when .env.local lacks it', () => {
    fs.writeFileSync(path.join(tmpDir, '.env.local'), 'ASTRID_OAUTH_CLIENT_ID=astrid_client_test\n')
    delete process.env[VAR]
    loadScriptEnv({ cwd: tmpDir, keychain: { platform: 'darwin', exec: vi.fn().mockReturnValue('kc-value') } })
    expect(process.env[VAR]).toBe('kc-value')
  })

  it('ADEV-643: the MCP launcher fills from Keychain before it checks for a missing secret', () => {
    const src = fs.readFileSync(path.join(ROOT, 'mcp', 'astrid-mcp-launch.js'), 'utf8')
    const fill = src.indexOf('fillOAuthSecretFromKeychain(')
    const check = src.indexOf("const missing = ['ASTRID_OAUTH_CLIENT_ID', 'ASTRID_OAUTH_CLIENT_SECRET']")
    expect(fill).toBeGreaterThan(-1)
    expect(check).toBeGreaterThan(fill)
  })

  it('ADEV-643: every script that reads the secret loads env through loadScriptEnv', () => {
    const scriptsDir = path.join(ROOT, 'scripts')
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name !== 'archive' && entry.name !== 'lib') walk(full)
        } else if (entry.name.endsWith('.ts')) {
          const text = fs.readFileSync(full, 'utf8')
          if (text.includes(VAR) && !text.includes('load-env')) offenders.push(path.relative(ROOT, full))
        }
      }
    }
    walk(scriptsDir)
    expect(offenders).toEqual([])
  })
})
