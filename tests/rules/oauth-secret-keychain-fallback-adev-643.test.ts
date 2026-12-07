/**
 * RULE — ADEV-643: every local reader of the Astrid OAuth client secret goes
 * through the Keychain fallback (scripts/lib/keychain-secret.js), so the
 * secret's line can be removed from a Mac's dotenv file.
 *
 * Behaviour is covered in tests/scripts/keychain-secret-adev-643.test.ts; this
 * file only scans the repo for readers that would bypass it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const VAR = 'ASTRID_OAUTH_CLIENT_SECRET'
const ROOT = process.cwd()

describe('the OAuth secret has one local resolution path (ADEV-643)', () => {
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
