/**
 * @vitest-environment jsdom
 */

/**
 * Rotating an app's client secret from its Connections row (ADEV-641).
 *
 * Jon, 2026-12-06, looking at the "Fixall scripts and Actions" row: "there is
 * no rotate / regenerate." Rotation existed only in the developer panel under
 * the collapsed "Something else" section. An app you made yourself now offers
 * Rotate on its row, with the same overlap picker, and shows the new secret
 * once. Apps that are not yours (approved third parties, Custom Agents) do not.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { V1Connection } from '@/lib/api-contracts/v1-ios-shapes'
import { withTaxonomy } from '@/lib/connections/connection-taxonomy'

const apiCallMock = vi.fn()
const getMock = vi.fn()
vi.mock('@/lib/api', () => ({
  apiCall: (...args: unknown[]) => apiCallMock(...args),
  apiGet: (...args: unknown[]) => getMock(...args),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
  refusalReason: () => null,
}))

vi.mock('@/hooks/use-toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-toast')>()
  return { ...actual, toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }
})

vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({
    t: (key: string, vars?: Record<string, string>) =>
      vars ? `${key}(${Object.values(vars).join(',')})` : key,
  }),
}))

import { ConnectionsList } from '@/components/connections-list'

const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body })

const row = (overrides: Partial<V1Connection> = {}): V1Connection =>
  withTaxonomy({
    id: 'row-1',
    kind: 'oauthClient',
    name: 'Fixall scripts and Actions',
    actsAs: null,
    scopes: ['tasks:read'],
    createdAt: '2026-09-05T10:00:00.000Z',
    lastUsedAt: null,
    expiresAt: null,
    status: 'active',
    revocable: true,
    manageIn: 'connections',
    detail: { clientId: 'astrid_client_abc' },
    ...overrides,
  })

const ROTATE = 'settingsPages.connections.rotate.action'

beforeEach(() => {
  apiCallMock.mockReset()
  getMock.mockReset()
})

describe('rotate an app secret from its Connections row (ADEV-641)', () => {
  it('ADEV-641: an app you own offers Rotate, posts the chosen overlap and shows the new secret once', async () => {
    getMock.mockResolvedValue(jsonResponse({ connections: [row()] }))
    apiCallMock.mockResolvedValue(
      jsonResponse({ clientSecret: 'new-secret-value', previousSecretExpiresAt: '2026-12-07T22:00:00.000Z' }),
    )

    render(<ConnectionsList />)
    await userEvent.click(await screen.findByRole('button', { name: ROTATE }))
    await userEvent.click(
      await screen.findByRole('button', { name: 'settingsPages.apiAccess.apps.rotate.day' }),
    )

    await waitFor(() => expect(apiCallMock).toHaveBeenCalledTimes(1))
    const [url, init] = apiCallMock.mock.calls[0]
    expect(url).toBe('/api/v1/oauth/clients/astrid_client_abc/rotate-secret')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ overlapHours: 24 })

    expect(
      await screen.findByText('settingsPages.apiAccess.apps.saveCredentialsNow'),
    ).toBeInTheDocument()
    expect(screen.getByText('new-secret-value')).toBeInTheDocument()
  })

  it('ADEV-641: apps that are not yours, and disabled apps, do not offer Rotate', async () => {
    getMock.mockResolvedValue(
      jsonResponse({
        connections: [
          row({ id: 'third', kind: 'authorizedApp', name: 'Someone else' }),
          row({ id: 'off', name: 'Disabled app', status: 'disabled' }),
        ],
      }),
    )

    render(<ConnectionsList />)
    await screen.findByText('Someone else')
    expect(screen.queryByRole('button', { name: ROTATE })).toBeNull()
  })
})
