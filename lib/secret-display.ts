/**
 * How to mention a secret without revealing any of it (ADEV-652).
 *
 * A prefix is part of the secret: `scripts/validate-mcp-oauth.ts` once printed the first 20
 * characters of a rotated OAuth client secret into an agent transcript. Use these instead of
 * `.substring(0, n)` on anything named like a token, secret, key or password.
 */
import { createHash } from 'crypto'

/** "set (64 chars)" or "not set". Presence and length only. */
export function describeSecret(value: string | null | undefined): string {
  return value ? `set (${value.length} chars)` : 'not set'
}

/** A 12-hex-char sha256 fingerprint, to tell two values apart or key a cache, never a prefix. */
export function secretFingerprint(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12)
}
