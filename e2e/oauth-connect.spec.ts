import { test, expect } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { createHash, randomBytes } from 'crypto'
import { gotoWithRetry } from './utils/test-helpers'

/**
 * Connecting an OAuth client end to end (ADEV-666).
 *
 * Every MCP host and agent script connects through register → consent → code
 * → token. Each piece is unit-tested against Prisma mocks; nothing checked
 * that the consent form's hidden fields, the redirect and the token route
 * work together. Breaking the form (say, dropping the hidden redirect_uri)
 * passes every unit test and stops every new connection.
 */

const REDIRECT_URI = 'http://127.0.0.1:53682/callback'
const SCOPE = 'tasks:read'

function pkcePair() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

async function registerClient(request: APIRequestContext) {
  const response = await request.post('/api/v1/oauth/register', {
    data: {
      client_name: `Connect e2e ${Date.now()}`,
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: 'none',
      scope: SCOPE,
    },
  })
  expect(response.status(), await response.text()).toBe(201)
  const body = (await response.json()) as { client_id: string; client_name: string }
  return { clientId: body.client_id, name: body.client_name }
}

/** Serves the loopback callback so the browser's redirect lands somewhere. */
async function captureCallback(page: Page): Promise<() => Promise<URL>> {
  let resolve!: (url: URL) => void
  const seen = new Promise<URL>(r => {
    resolve = r
  })
  await page.route(`${REDIRECT_URI}**`, route => {
    resolve(new URL(route.request().url()))
    return route.fulfill({ status: 200, contentType: 'text/html', body: 'callback' })
  })
  return () => seen
}

function authorizeUrl(clientId: string, state: string, challenge: string) {
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    state,
    scope: SCOPE,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  return `/oauth/authorize?${query.toString()}`
}

test.describe('Connecting an OAuth client (ADEV-666)', () => {
  test('register, approve on the consent screen, exchange the code, call the API', async ({
    page,
    request,
    playwright,
    baseURL,
  }) => {
    const { clientId, name } = await registerClient(request)
    const { verifier, challenge } = pkcePair()
    const state = `state-${Date.now()}`
    const callback = await captureCallback(page)

    await gotoWithRetry(page, authorizeUrl(clientId, state, challenge))
    await expect(page.getByText(name, { exact: true })).toBeVisible()
    await expect(page.getByText(SCOPE, { exact: true }).first()).toBeVisible()

    await page.getByRole('button', { name: 'Approve Access', exact: true }).click()
    const redirected = await callback()
    expect(redirected.searchParams.get('state')).toBe(state)
    expect(redirected.searchParams.get('error')).toBeNull()
    const code = redirected.searchParams.get('code')
    expect(code).toBeTruthy()

    // A clean context: the signed-in cookies must not stand in for the token. (The CI
    // server answers unauthenticated reads with 200, so a 401 check would prove nothing.)
    const api = await playwright.request.newContext({ baseURL })
    try {
      const tokenResponse = await api.post('/api/v1/oauth/token', {
        form: {
          grant_type: 'authorization_code',
          code: code!,
          client_id: clientId,
          redirect_uri: REDIRECT_URI,
          code_verifier: verifier,
        },
      })
      expect(tokenResponse.status(), await tokenResponse.text()).toBe(200)
      const token = (await tokenResponse.json()) as { access_token: string }
      expect(token.access_token).toBeTruthy()

      const tasks = await api.get('/api/v1/tasks', { headers: { 'X-OAuth-Token': token.access_token } })
      expect(tasks.status(), await tasks.text()).toBe(200)
    } finally {
      await api.dispose()
    }
  })

  test('Deny redirects with access_denied and issues no code', async ({ page, request }) => {
    const { clientId } = await registerClient(request)
    const { challenge } = pkcePair()
    const state = `denied-${Date.now()}`
    const callback = await captureCallback(page)

    await gotoWithRetry(page, authorizeUrl(clientId, state, challenge))
    await page.getByRole('button', { name: 'Deny', exact: true }).click()

    const redirected = await callback()
    expect(redirected.searchParams.get('error')).toBe('access_denied')
    expect(redirected.searchParams.get('state')).toBe(state)
    expect(redirected.searchParams.get('code')).toBeNull()
  })
})
