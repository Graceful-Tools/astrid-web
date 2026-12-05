/**
 * A NextAuth session cookie for a UI-test account (ADEV-390). Shared by
 * `scripts/uitest-account.ts` (direct database mode) and `/api/internal/uitest-runs` (the narrow
 * login), so both mint the same claim shape.
 */

import { encode } from 'next-auth/jwt'
import { randomUUID } from 'crypto'

/** Matches `session.maxAge` in lib/auth-config.ts. */
export const UITEST_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60

/** The cookie name the app sends and the server reads over HTTPS. */
export const UITEST_SESSION_COOKIE_NAME = '__Secure-next-auth.session-token'

/** A session cookie for `user`, with the claim shape `renewSessionToken` produces. */
export async function mintUITestSessionCookie(
  user: { id: string; email: string | null; name: string | null },
  secret: string,
  nowMs: number = Date.now(),
): Promise<{ cookie: string; exp: number }> {
  const now = Math.floor(nowMs / 1000)
  const exp = now + UITEST_SESSION_MAX_AGE_SECONDS
  // Same claim shape `renewSessionToken` produces, so the server cannot tell this apart from a
  // token issued by a real sign-in.
  const token = await encode({
    token: { id: user.id, sub: user.id, email: user.email, name: user.name, iat: now, exp, jti: randomUUID() },
    secret,
    maxAge: UITEST_SESSION_MAX_AGE_SECONDS,
  })
  return { cookie: `${UITEST_SESSION_COOKIE_NAME}=${token}`, exp }
}
