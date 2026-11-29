/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-431 — the Data sources section adds experiment and estimate services as well as metrics, and
 * each row shows its kind and what uses it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiDelete: vi.fn() }))
vi.mock('@/lib/api', () => api)

import { ProjectConnectionsSection } from '@/components/projects/ProjectConnectionsSection'

const connector = (over: Record<string, unknown>) => ({
  id: 'c1',
  projectId: 'p1',
  kind: 'metric',
  serviceKey: 'acme',
  name: 'Acme',
  endpointUrl: null,
  hasCredential: true,
  state: 'ok',
  lastOkAt: null,
  lastError: null,
  createdAt: '2026-11-29T00:00:00Z',
  ...over,
})

function respond(connectors: unknown[], goalSignals: Record<string, unknown>) {
  api.apiGet.mockImplementation(async (url: string) => ({
    json: async () => (url.endsWith('/capabilities') ? { goalSignals } : { connectors }),
  }))
}

beforeEach(() => vi.resetAllMocks())

describe('Data sources kinds (ADEV-431)', () => {
  it('shows each row with its kind and what uses it', async () => {
    respond(
      [
        connector({ usedBy: { goals: 2, guardrails: 1, tasks: 0 } }),
        connector({ id: 'c2', kind: 'experiment', name: 'Flags', usedBy: { goals: 0, guardrails: 0, tasks: 3 } }),
        connector({ id: 'c3', kind: 'estimator', name: 'Sizer', usedBy: { goals: 0, guardrails: 0, tasks: 0 } }),
      ],
      { metricSources: [], experimentSources: [], estimators: [], customEndpoints: false },
    )
    render(<ProjectConnectionsSection projectId="p1" />)
    const lines = await screen.findAllByTestId('project-connector-kind')
    expect(lines.map(l => l.textContent)).toEqual([
      'Metrics · Goals: 2, Guardrails: 1',
      'Experiments · Tasks: 3',
      'Estimates · Not used yet',
    ])
    // Only a metric source can be tested.
    expect(screen.getAllByRole('button', { name: 'Test' })).toHaveLength(1)
  })

  it('offers a kind chooser only for kinds the deployment has services for', async () => {
    respond([], {
      metricSources: [{ key: 'acme', name: 'Acme' }],
      experimentSources: [{ key: 'flags', name: 'Flags' }],
      estimators: [{ key: 'builtin', name: 'Built-in estimator' }],
      customEndpoints: false,
    })
    render(<ProjectConnectionsSection projectId="p1" />)
    const chooser = await screen.findByRole('combobox', { name: 'Kind of source' })
    expect(chooser).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Service' })).toBeTruthy())
  })

  it('draws nothing when the deployment offers no service and the project has none', async () => {
    respond([], { metricSources: [], experimentSources: [], estimators: [{ key: 'builtin', name: 'Built-in estimator' }], customEndpoints: false })
    const { container } = render(<ProjectConnectionsSection projectId="p1" />)
    await waitFor(() => expect(api.apiGet).toHaveBeenCalledTimes(2))
    expect(container.querySelector('[data-testid="project-connections"]')).toBeNull()
  })
})
