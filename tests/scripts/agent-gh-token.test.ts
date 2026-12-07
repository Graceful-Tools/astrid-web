import { generateKeyPairSync, createVerify } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  base64Url,
  buildAppJwt,
  mintInstallationToken,
  normalizeKeychainKey,
  parseRepoList,
} from '../../scripts/lib/agent-gh-token'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

describe('agent-gh-token (ADEV-563)', () => {
  it('signs an RS256 app JWT that verifies and expires within 10 minutes', () => {
    const jwt = buildAppJwt('12345', pem, 1_000_000)
    const [h, p, s] = jwt.split('.')
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' })
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString())
    expect(claims.iss).toBe('12345')
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600)
    const v = createVerify('RSA-SHA256').update(`${h}.${p}`)
    expect(v.verify(publicKey, Buffer.from(s, 'base64url'))).toBe(true)
  })

  it('base64url has no padding or unsafe characters', () => {
    expect(base64Url(Buffer.from([251, 255, 254]))).toBe('-__-')
  })

  it('parses a repo list, defaulting to the cloud worker repos', () => {
    expect(parseRepoList('astrid-ios, astrid-windows')).toEqual(['astrid-ios', 'astrid-windows'])
    expect(parseRepoList(undefined)).toEqual(['astrid-web', 'astrid-core'])
    expect(() => parseRepoList('a/b')).toThrow(/repo name/)
  })

  it('mints a token scoped to the named repos with only contents, PR and actions-read', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      if (url.endsWith('/app/installations')) {
        return new Response(JSON.stringify([{ id: 7, account: { login: 'Graceful-Tools' } }]), { status: 200 })
      }
      return new Response(JSON.stringify({ token: 'ghs_secret' }), { status: 201 })
    })
    const token = await mintInstallationToken({
      appId: '1',
      privateKey: pem,
      owner: 'Graceful-Tools',
      repos: ['astrid-ios'],
      fetchFn: fetchFn as never,
    })
    expect(token).toBe('ghs_secret')
    const body = JSON.parse(String(calls[1].init.body))
    expect(body.repositories).toEqual(['astrid-ios'])
    expect(body.permissions).toEqual({ contents: 'write', pull_requests: 'write', actions: 'read' })
    expect(calls[1].url).toContain('/app/installations/7/access_tokens')
  })

  it('fails with the status and never the key in the message', async () => {
    const fetchFn = vi.fn(async () => new Response('{"message":"Bad credentials"}', { status: 401 }))
    const err = await mintInstallationToken({
      appId: '1',
      privateKey: pem,
      owner: 'o',
      repos: ['r'],
      fetchFn: fetchFn as never,
    }).catch((e: Error) => e)
    expect((err as Error).message).toMatch(/401/)
    expect((err as Error).message).not.toContain('BEGIN')
  })
})

describe('normalizeKeychainKey (ADEV-598)', () => {
  it('decodes a multi-line key that the Keychain returned as hex', () => {
    expect(normalizeKeychainKey(Buffer.from(pem, 'utf8').toString('hex'))).toBe(pem)
  })
  it('expands a key stored on one line with literal backslash-n', () => {
    expect(normalizeKeychainKey(pem.trim().replace(/\n/g, '\\n'))).toBe(pem.trim())
  })
  it('leaves a real multi-line key untouched', () => {
    expect(normalizeKeychainKey(pem)).toBe(pem)
  })
})

describe('normalizeKeychainKey on Windows Credential Manager blobs (ADEV-651)', () => {
  // agent-gh-token.ps1 hands the raw blob over as hex: a key stored as UTF-8 is the only form that
  // fits Credential Manager's 2,560-byte cap, and one stored by cmdkey is UTF-16LE.
  it('decodes a blob stored as UTF-8', () => {
    expect(normalizeKeychainKey(Buffer.from(pem, 'utf8').toString('hex'))).toBe(pem)
  })
  it('decodes a blob stored as UTF-16LE', () => {
    expect(normalizeKeychainKey(Buffer.from(pem, 'utf16le').toString('hex'))).toBe(pem)
  })
  it('expands literal backslash-n inside a UTF-16LE blob, as cmdkey stored it', () => {
    const oneLine = pem.trim().replace(/\n/g, '\\n')
    expect(normalizeKeychainKey(Buffer.from(oneLine, 'utf16le').toString('hex'))).toBe(pem.trim())
  })
  it('a 2048-bit key as UTF-8 fits the 2,560-byte cap, and as UTF-16LE does not', () => {
    const { privateKey: rsa } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const pkcs1 = rsa.export({ type: 'pkcs1', format: 'pem' }).toString()
    expect(Buffer.byteLength(pkcs1, 'utf8')).toBeLessThanOrEqual(2560)
    expect(Buffer.byteLength(pkcs1, 'utf16le')).toBeGreaterThan(2560)
  })
})
