/** Request and error shapes shared by the public OAuth endpoints. */

import { NextResponse, type NextRequest } from 'next/server'

/** OAuth bodies are form-urlencoded; JSON is accepted for convenience. */
export async function parseOAuthBody(req: NextRequest): Promise<Record<string, string>> {
  const contentType = req.headers.get('content-type')

  if (contentType?.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(await req.text()))
  }
  if (contentType?.includes('application/json')) {
    return await req.json()
  }
  return {}
}

export function oauthError(error: string, description?: string, statusCode = 400): NextResponse {
  return NextResponse.json(
    { error, error_description: description },
    { status: statusCode, headers: { 'Cache-Control': 'no-store' } },
  )
}
