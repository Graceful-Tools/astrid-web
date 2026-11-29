/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-475 — each goal picks its own data source in "Read it from". There is no Data sources section:
 * a service is connected from the goal's row, reused by the next goal, tested in place, and goes with
 * its last user.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { connectorView, jsonResponse, respondWithSources } from '../helpers/project-sources-api'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiDelete: vi.fn() }))
vi.mock('@/lib/api', () => api)
vi.mock('@/components/ui/select', () => import('../helpers/native-select'))

import { ProjectGoalsEditor } from '@/components/projects/ProjectGoalsEditor'
import { JudgingSourcesRow } from '@/components/projects/JudgingSourcesRow'
import type { GoalsAndGuardrails } from '@/lib/goals-guardrails'

const BASE = '/api/v1/projects/p1/connectors'
const SOURCE = 'Read it from: data source'

/** The editor is controlled; this holds its value the way the settings dialog does. */
function Harness({ initial, onValue }: { initial: GoalsAndGuardrails; onValue?: (v: GoalsAndGuardrails) => void }) {
  const [value, setValue] = React.useState(initial)
  return (
    <ProjectGoalsEditor
      projectId="p1"
      value={value}
      onChange={next => {
        setValue(next)
        onValue?.(next)
      }}
    />
  )
}

const twoGoals: GoalsAndGuardrails = {
  goals: [
    { id: 'g1', statement: 'One' },
    { id: 'g2', statement: 'Two' },
  ],
  guardrails: [],
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('ADEV-475 goal data sources', () => {
  it('first connect: choosing a service in the goal row creates the connector, tests it and binds the goal', async () => {
    respondWithSources(api, { goalSignals: { metricSources: [{ key: 'acme', name: 'Acme' }] } })
    const created = connectorView({ id: 'new1' })
    api.apiPost.mockResolvedValueOnce(jsonResponse(created)).mockResolvedValueOnce(jsonResponse({ ok: true, error: null, reading: null, connector: created }))
    const seen = vi.fn()
    render(<Harness initial={twoGoals} onValue={seen} />)
    const row = within(screen.getAllByTestId('project-goal-row')[0])
    fireEvent.change(await row.findByLabelText(SOURCE), { target: { value: 's:acme' } })
    await waitFor(() => expect(row.getByTestId('connector-picker-status').textContent).toBe('The service answered.'))
    expect(api.apiPost).toHaveBeenNthCalledWith(1, BASE, { kind: 'metric', serviceKey: 'acme' })
    expect(api.apiPost).toHaveBeenNthCalledWith(2, `${BASE}/new1/test`, {})
    expect(seen.mock.calls.at(-1)![0].goals[0].metric.source).toEqual({ connectorId: 'new1', metricKey: '' })
    // The connector's id is never shown or typed.
    expect(screen.queryByDisplayValue('new1')).toBeNull()
  })

  it('a custom endpoint opens its URL and key in the row, and sends the key once', async () => {
    respondWithSources(api, { goalSignals: { customEndpoints: true } })
    const created = connectorView({ id: 'cu1', serviceKey: 'custom', name: 'Custom', endpointUrl: 'https://m.example.com' })
    api.apiPost.mockResolvedValueOnce(jsonResponse(created)).mockResolvedValueOnce(jsonResponse({ ok: true, error: null, reading: null, connector: created }))
    render(<Harness initial={twoGoals} />)
    const row = within(screen.getAllByTestId('project-goal-row')[0])
    fireEvent.change(await row.findByLabelText(SOURCE), { target: { value: 'custom' } })
    fireEvent.change(row.getByLabelText('Endpoint URL (https)'), { target: { value: 'https://m.example.com' } })
    fireEvent.change(row.getByLabelText('Key (stored encrypted, never shown again)'), { target: { value: 's3cret' } })
    fireEvent.click(row.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(api.apiPost).toHaveBeenCalledTimes(2))
    expect(api.apiPost).toHaveBeenNthCalledWith(1, BASE, { kind: 'metric', serviceKey: 'custom', endpointUrl: 'https://m.example.com', credential: 's3cret' })
    // Connected: the fields close, and no key is left on screen.
    await waitFor(() => expect(row.queryByTestId('connect-fields')).toBeNull())
    expect(screen.queryByDisplayValue('s3cret')).toBeNull()
  })

  it('reuse: a connected service is offered to the next goal with no credential prompt and no new connector', async () => {
    respondWithSources(api, { connectors: [connectorView()], goalSignals: { metricSources: [{ key: 'acme', name: 'Acme' }], customEndpoints: true } })
    const seen = vi.fn()
    render(<Harness initial={twoGoals} onValue={seen} />)
    const second = within(screen.getAllByTestId('project-goal-row')[1])
    const picker = (await second.findByLabelText(SOURCE)) as HTMLSelectElement
    // The connected service is offered once, by name, not again as something to connect.
    expect(Array.from(picker.options).map(o => o.value)).toEqual(['', 'none', 'c:c1', 'custom'])
    fireEvent.change(picker, { target: { value: 'c:c1' } })
    expect(second.queryByTestId('connect-fields')).toBeNull()
    expect(api.apiPost).not.toHaveBeenCalled()
    expect(seen.mock.calls.at(-1)![0].goals[1].metric.source).toEqual({ connectorId: 'c1', metricKey: '' })
  })

  it('a failed connect or test is shown in the row', async () => {
    respondWithSources(api, { connectors: [connectorView()], goalSignals: { metricSources: [{ key: 'other', name: 'Other' }] } })
    const initial: GoalsAndGuardrails = {
      goals: [{ id: 'g1', statement: 'One', metric: { direction: 'up', source: { connectorId: 'c1', metricKey: 'k' } } }],
      guardrails: [],
    }
    render(<Harness initial={initial} />)
    const row = within(screen.getByTestId('project-goal-row'))
    await row.findByLabelText(SOURCE)

    api.apiPost.mockResolvedValueOnce(jsonResponse({ ok: false, error: 'HTTP 500', reading: null, connector: connectorView({ state: 'error' }) }))
    fireEvent.click(row.getByTestId('connector-picker-test'))
    await waitFor(() => expect(row.getByTestId('connector-picker-status').textContent).toBe('The service did not answer correctly.'))
    expect(api.apiPost).toHaveBeenLastCalledWith(`${BASE}/c1/test`, { metricKey: 'k' })

    api.apiPost.mockResolvedValueOnce(jsonResponse({ ok: true, error: null, reading: { key: 'k', status: 'ok', value: 42, unit: 'ms' }, connector: connectorView() }))
    fireEvent.click(row.getByTestId('connector-picker-test'))
    await waitFor(() => expect(row.getByTestId('connector-picker-status').textContent).toBe('Reads 42 ms'))

    api.apiPost.mockRejectedValueOnce(new Error('refused'))
    fireEvent.change(row.getByLabelText(SOURCE), { target: { value: 's:other' } })
    await waitFor(() => expect(row.getByTestId('connector-picker-status').textContent).toContain('Could not connect that service'))
  })

  it('removing the last goal or guardrail that reads a connector removes the connector; a shared one stays', async () => {
    respondWithSources(api, { connectors: [connectorView()] })
    api.apiDelete.mockResolvedValue({})
    const source = { connectorId: 'c1', metricKey: 'k' }
    const initial: GoalsAndGuardrails = {
      goals: [
        { id: 'g1', statement: 'One', metric: { direction: 'up', source } },
        { id: 'g2', statement: 'Two', metric: { direction: 'up', source } },
      ],
      guardrails: [],
    }
    render(<Harness initial={initial} />)
    await screen.findAllByLabelText(SOURCE)
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0])
    expect(api.apiDelete).not.toHaveBeenCalled()
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0])
    await waitFor(() => expect(api.apiDelete).toHaveBeenCalledWith(`${BASE}/c1`))
  })

  it('clearing a goal\'s source removes a connector no other row reads, but never one a task experiment reads', async () => {
    respondWithSources(api, {
      connectors: [connectorView(), connectorView({ id: 'c2', kind: 'metric', serviceKey: 'b', name: 'B', usedBy: { goals: 1, guardrails: 0, tasks: 2 } })],
    })
    api.apiDelete.mockResolvedValue({})
    const initial: GoalsAndGuardrails = {
      goals: [
        { id: 'g1', statement: 'One', metric: { direction: 'up', source: { connectorId: 'c1', metricKey: 'k' } } },
        { id: 'g2', statement: 'Two', metric: { direction: 'up', source: { connectorId: 'c2', metricKey: 'k' } } },
      ],
      guardrails: [],
    }
    render(<Harness initial={initial} />)
    const pickers = await screen.findAllByLabelText(SOURCE)
    fireEvent.change(pickers[1], { target: { value: 'none' } })
    expect(api.apiDelete).not.toHaveBeenCalled()
    fireEvent.change(pickers[0], { target: { value: 'none' } })
    await waitFor(() => expect(api.apiDelete).toHaveBeenCalledWith(`${BASE}/c1`))
    expect(api.apiDelete).toHaveBeenCalledTimes(1)
  })

  it('draws no source picker when the project\'s sources cannot be read', async () => {
    api.apiGet.mockRejectedValue(new Error('403'))
    render(<Harness initial={twoGoals} />)
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled())
    expect(screen.queryByTestId('connector-picker')).toBeNull()
  })
})

describe('ADEV-475 judging sources row', () => {
  it('connects an experiment service inline and lists what is connected with a remove button', async () => {
    respondWithSources(api, {
      connectors: [connectorView({ id: 'e1', kind: 'experiment', serviceKey: 'flags', name: 'Flags' })],
      goalSignals: { experimentSources: [{ key: 'flags', name: 'Flags' }, { key: 'ab', name: 'AB' }], estimators: [{ key: 'builtin', name: 'Built-in' }] },
    })
    api.apiPost.mockResolvedValueOnce(jsonResponse(connectorView({ id: 'e2', kind: 'experiment', serviceKey: 'ab', name: 'AB' })))
    api.apiDelete.mockResolvedValue({})
    render(<JudgingSourcesRow projectId="p1" />)
    const row = within(await screen.findByTestId('project-judging-source-experiment'))
    expect(row.getAllByTestId('project-judging-connector')).toHaveLength(1)
    // The built-in estimator needs no connector, so there is no estimator row.
    expect(screen.queryByTestId('project-judging-source-estimator')).toBeNull()

    fireEvent.change(row.getByTestId('project-judging-add-experiment'), { target: { value: 'ab' } })
    await waitFor(() => expect(row.getAllByTestId('project-judging-connector')).toHaveLength(2))
    expect(api.apiPost).toHaveBeenCalledWith(BASE, { kind: 'experiment', serviceKey: 'ab' })

    fireEvent.click(row.getAllByRole('button', { name: 'Remove connection' })[0])
    await waitFor(() => expect(row.getAllByTestId('project-judging-connector')).toHaveLength(1))
    expect(api.apiDelete).toHaveBeenCalledWith(`${BASE}/e1`)
  })

  it('draws nothing when the deployment offers no judging service and none is connected', async () => {
    respondWithSources(api, { goalSignals: { estimators: [{ key: 'builtin', name: 'Built-in' }] } })
    const { container } = render(<JudgingSourcesRow projectId="p1" />)
    await waitFor(() => expect(api.apiGet).toHaveBeenCalledTimes(2))
    expect(container.querySelector('[data-testid="project-judging-sources"]')).toBeNull()
  })
})
