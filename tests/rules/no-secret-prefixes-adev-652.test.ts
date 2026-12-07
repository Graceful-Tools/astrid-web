/**
 * RULE — ADEV-652: never print or key on the leading characters of a secret, token or key.
 *
 * 2026-12-06: `scripts/validate-mcp-oauth.ts` printed the first 20 characters of a freshly
 * rotated OAuth client secret into an agent transcript. The secret-dump hook can't see it,
 * because the command doesn't look like a dump. Thirteen more sites did the same with tokens,
 * keys and a session token. A prefix is part of the secret, and a "first 8 chars" cache key
 * also collides across keys that share a vendor prefix (`sk-ant-a…`).
 *
 * Use `describeSecret()` ("set (N chars)") for display and `secretFingerprint()` (a sha256
 * prefix) to tell values apart. Both are in lib/secret-display.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { describeSecret, secretFingerprint } from '@/lib/secret-display'

const ROOT = process.cwd()
const DIRS = ['lib', 'scripts', 'mcp', 'app', 'services']
const SKIP = new Set(['node_modules', 'archive', 'dist'])
// `<name containing token/secret/key/password>` [?] `.substring(0, n)` or `.slice(0, n)`
const PREFIX_OF_SECRET = /\b[\w.]*(?:token|secret|key|password)\w*\??\.(?:substring|slice)\(\s*0\s*,\s*\d+\s*\)/i

function sourceFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) sourceFiles(full, out)
    else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) out.push(full)
  }
  return out
}

describe('no secret prefixes (ADEV-652)', () => {
  it('ADEV-652: no source takes the leading characters of a secret-named value', () => {
    const offenders: string[] = []
    for (const dir of DIRS) {
      for (const file of sourceFiles(path.join(ROOT, dir))) {
        fs.readFileSync(file, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            if (PREFIX_OF_SECRET.test(line)) offenders.push(`${path.relative(ROOT, file)}:${i + 1}`)
          })
      }
    }
    expect(offenders).toEqual([])
  })

  it('ADEV-652: validate-mcp-oauth describes credentials without showing them', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', 'validate-mcp-oauth.ts'), 'utf8')
    expect(src).toContain('describeSecret(')
    expect(src).not.toMatch(/value\.(substring|slice)\(/)
  })

  it('ADEV-652: describeSecret reveals only presence and length', () => {
    expect(describeSecret('abcdef0123456789')).toBe('set (16 chars)')
    expect(describeSecret('')).toBe('not set')
    expect(describeSecret(undefined)).toBe('not set')
    expect(describeSecret('abcdef0123456789')).not.toContain('abc')
  })

  it('ADEV-652: secretFingerprint is stable, short, and not a prefix of the value', () => {
    const fp = secretFingerprint('sk-ant-api03-example')
    expect(fp).toMatch(/^[0-9a-f]{12}$/)
    expect(fp).toBe(secretFingerprint('sk-ant-api03-example'))
    expect(fp).not.toBe(secretFingerprint('sk-ant-api03-other'))
    expect('sk-ant-api03-example'.startsWith(fp)).toBe(false)
  })
})
