/**
 * The App Store Connect key can live once per machine, in the file named by
 * ASC_ENV_FILE (the arrangement astrid-ios already uses), instead of in every
 * checkout's .env.local. Pin that the file is a fallback only: it fills the
 * four ASC names nothing else set, never overrides, never imports other names,
 * and is inert when unset or unreadable.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ASC_ENV_FILE_VARS, fillAscFromEnvFile } from '../../scripts/lib/asc-env-file'
import { loadScriptEnv } from '../../scripts/lib/load-env'

const UNRELATED = 'ASTRID_TEST_ONLY_UNRELATED_SECRET'
const MANAGED = [...ASC_ENV_FILE_VARS, 'ASC_ENV_FILE', UNRELATED]

let tmpDir: string
let saved: Record<string, string | undefined>

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asc-env-file-'))
  // A developer machine may export ASC_ENV_FILE; start every test from a clean slate.
  saved = Object.fromEntries(MANAGED.map(name => [name, process.env[name]]))
  for (const name of MANAGED) delete process.env[name]
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
  for (const name of MANAGED) {
    if (saved[name] === undefined) delete process.env[name]
    else process.env[name] = saved[name]
  }
})

function writeAscFile(contents: string): string {
  const file = path.join(tmpDir, 'asc.env')
  fs.writeFileSync(file, contents)
  return file
}

const FULL =
  'APPLE_ASC_KEY_ID=key-from-file\n' +
  'APPLE_ASC_ISSUER_ID=issuer-from-file\n' +
  'APPLE_ASC_PRIVATE_KEY="pem-from-file"\n' +
  'APPLE_APP_STORE_APP_ID=123\n'

describe('fillAscFromEnvFile', () => {
  it('fills the four App Store Connect names from the file', () => {
    const env: Record<string, string | undefined> = { ASC_ENV_FILE: writeAscFile(FULL) }

    const filled = fillAscFromEnvFile(env)

    expect(filled.sort()).toEqual([...ASC_ENV_FILE_VARS].sort())
    expect(env.APPLE_ASC_KEY_ID).toBe('key-from-file')
    expect(env.APPLE_ASC_PRIVATE_KEY).toBe('pem-from-file')
    expect(env.APPLE_APP_STORE_APP_ID).toBe('123')
  })

  it('never overrides a value that is already set', () => {
    const env: Record<string, string | undefined> = {
      ASC_ENV_FILE: writeAscFile(FULL),
      APPLE_ASC_KEY_ID: 'key-from-env',
    }

    const filled = fillAscFromEnvFile(env)

    expect(env.APPLE_ASC_KEY_ID).toBe('key-from-env')
    expect(filled).not.toContain('APPLE_ASC_KEY_ID')
    expect(env.APPLE_ASC_ISSUER_ID).toBe('issuer-from-file')
  })

  it('treats an explicitly empty value as unset, like the scripts that read it', () => {
    const env: Record<string, string | undefined> = {
      ASC_ENV_FILE: writeAscFile(FULL),
      APPLE_APP_STORE_APP_ID: '',
    }

    const filled = fillAscFromEnvFile(env)

    expect(env.APPLE_APP_STORE_APP_ID).toBe('123')
    expect(filled).toContain('APPLE_APP_STORE_APP_ID')
  })

  it('reads only the App Store Connect names, whatever else the file holds', () => {
    const env: Record<string, string | undefined> = {
      ASC_ENV_FILE: writeAscFile(`${FULL}${UNRELATED}=must-not-leak\n`),
    }

    fillAscFromEnvFile(env)

    expect(env[UNRELATED]).toBeUndefined()
  })

  it('is inert when ASC_ENV_FILE is unset', () => {
    const env: Record<string, string | undefined> = {}

    expect(fillAscFromEnvFile(env)).toEqual([])
    expect(env).toEqual({})
  })

  it('is inert when the file cannot be read', () => {
    const env: Record<string, string | undefined> = { ASC_ENV_FILE: path.join(tmpDir, 'missing.env') }

    expect(fillAscFromEnvFile(env)).toEqual([])
    expect(env.APPLE_ASC_KEY_ID).toBeUndefined()
  })
})

describe('loadScriptEnv with ASC_ENV_FILE', () => {
  it('fills the key when .env.local no longer carries it', () => {
    fs.writeFileSync(path.join(tmpDir, '.env.local'), `${UNRELATED}=kept\n`)
    process.env.ASC_ENV_FILE = writeAscFile(FULL)

    loadScriptEnv({ cwd: tmpDir })

    expect(process.env.APPLE_ASC_KEY_ID).toBe('key-from-file')
    expect(process.env[UNRELATED]).toBe('kept')
  })

  it('lets a .env.local line win over the file', () => {
    fs.writeFileSync(path.join(tmpDir, '.env.local'), 'APPLE_ASC_KEY_ID=key-from-env-local\n')
    process.env.ASC_ENV_FILE = writeAscFile(FULL)

    loadScriptEnv({ cwd: tmpDir })

    expect(process.env.APPLE_ASC_KEY_ID).toBe('key-from-env-local')
    expect(process.env.APPLE_ASC_ISSUER_ID).toBe('issuer-from-file')
  })

  it('fills the key in a checkout with no .env.local at all', () => {
    process.env.ASC_ENV_FILE = writeAscFile(FULL)

    const result = loadScriptEnv({ cwd: tmpDir })

    expect(result.path).toBeNull()
    expect(process.env.APPLE_ASC_KEY_ID).toBe('key-from-file')
  })
})
