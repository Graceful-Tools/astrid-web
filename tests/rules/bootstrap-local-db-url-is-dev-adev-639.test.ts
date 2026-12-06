import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

// ADEV-639: bootstrap-agent-machine.ps1 flagged DATABASE_URL_DIRECT even when it points at the
// local Postgres, so a dev-only machine could never pass. A URL whose host is localhost,
// 127.0.0.1 or [::1] is a dev value; the host is what follows the authority's '@'.
const script = readFileSync(join(process.cwd(), 'scripts/bootstrap-agent-machine.ps1'), 'utf8')
const literal = script.match(/^\$localHostUrl = '(.*)'\r?$/m)?.[1]
// PowerShell escapes a single quote inside '...' by doubling it.
const local = literal ? new RegExp(literal.replace(/''/g, "'"), 'i') : null

describe('ADEV-639: a local database URL is not a production key', () => {
  it('the script defines the local-host rule and applies it to the production-key scan', () => {
    expect(local).not.toBeNull()
    expect(script).toMatch(/-notmatch \$localHostUrl/)
  })

  it.each([
    'DATABASE_URL_DIRECT=postgresql://localhost:5432/astrid',
    'DATABASE_URL_DIRECT="postgresql://user:pw@localhost:5432/astrid"',
    "DATABASE_URL_DIRECT='postgres://127.0.0.1/astrid'",
    'DATABASE_URL_DIRECT=postgres://u:p@[::1]:5432/db',
    'DATABASE_URL_DIRECT=postgres://localhost',
  ])('passes %s', (line) => {
    expect(local!.test(line)).toBe(true)
  })

  it.each([
    'DATABASE_URL_DIRECT=postgres://localhost:pw@db.example.com/astrid',
    'DATABASE_URL_DIRECT=postgresql://u:p@ep-1.neon.tech/db',
    'DATABASE_URL_DIRECT=postgres://localhost.example.com/db',
    'DATABASE_URL_DIRECT=postgres://127.0.0.1.evil.com/db',
    'DATABASE_URL_DIRECT=abc123',
  ])('still flags %s', (line) => {
    expect(local!.test(line)).toBe(false)
  })
})
