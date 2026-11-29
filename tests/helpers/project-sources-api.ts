/**
 * The project-sources reads a goals editor makes (ADEV-475): the project's connectors and the
 * deployment's offering. Pass `api` from `vi.hoisted` and mock `@/lib/api` with it.
 */
import { vi } from 'vitest'

export const connectorView = (over: Record<string, unknown> = {}) => ({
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
  usedBy: { goals: 0, guardrails: 0, tasks: 0 },
  ...over,
})

export interface SourcesFixture {
  connectors?: unknown[]
  goalSignals?: Record<string, unknown>
}

export function respondWithSources(
  api: { apiGet: ReturnType<typeof vi.fn> },
  { connectors = [], goalSignals = {} }: SourcesFixture = {},
) {
  api.apiGet.mockImplementation(async (url: string) => ({
    json: async () =>
      url.endsWith('/capabilities')
        ? { goalSignals: { metricSources: [], experimentSources: [], estimators: [], customEndpoints: false, ...goalSignals } }
        : { connectors },
  }))
}

export const jsonResponse = (body: unknown) => ({ json: async () => body })
