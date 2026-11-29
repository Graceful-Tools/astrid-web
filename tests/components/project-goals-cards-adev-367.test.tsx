/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-367 (web half of ADEV-365): goals and guardrails are numbered cards with every field labeled.
 * Also carries the editor's metric and live-reading behaviour (ADEV-276) that the board strip used to show.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { connectorView, respondWithSources } from '../helpers/project-sources-api'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiDelete: vi.fn() }))
vi.mock('@/lib/api', () => api)
vi.mock('@/components/ui/select', () => import('../helpers/native-select'))

import { ProjectGoalsEditor, inferDirection, withoutDraftIds } from '@/components/projects/ProjectGoalsEditor'

const HOUR = 3_600_000
const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR).toISOString()

const value = {
  goals: [
    { id: 'g1', statement: 'One' },
    { id: 'g2', statement: 'Two' },
  ],
  guardrails: [{ id: 'r1', statement: 'Stay legal', kind: 'enforced' as const }],
}

const SOURCE_LABEL = 'Read it from: data source'

beforeEach(() => {
  vi.resetAllMocks()
  respondWithSources(api, {
    connectors: [connectorView({ id: 'sentry', serviceKey: 'sentry', name: 'Sentry' }), connectorView({ id: 'c', name: 'Acme' })],
  })
})

describe('ADEV-367 goals editor cards', () => {
  it('numbers each goal and guardrail card', () => {
    render(<ProjectGoalsEditor projectId="p1" value={value} onChange={() => {}} />)
    expect(screen.getAllByTestId('project-goal-card-title').map(e => e.textContent)).toEqual(['Goal 1', 'Goal 2'])
    expect(screen.getAllByTestId('project-guardrail-card-title').map(e => e.textContent)).toEqual(['Guardrail 1'])
  })

  it('labels the goal fields', async () => {
    render(<ProjectGoalsEditor projectId="p1" value={value} onChange={() => {}} />)
    await screen.findAllByLabelText(SOURCE_LABEL)
    const labels = Array.from(screen.getAllByTestId('project-goal-row')[0].querySelectorAll('label')).map(l => l.textContent)
    for (const label of ['Goal', SOURCE_LABEL, 'Metric', 'Target', 'Target date']) expect(labels).toContain(label)
    for (const gone of ['Measure', 'Better when', 'Unit', 'Current']) expect(labels).not.toContain(gone)
  })

  it('ADEV-434: infers which way is better from the target against the reading', () => {
    expect(inferDirection(0, 3, 'up')).toBe('down')
    expect(inferDirection(99, 3, 'down')).toBe('up')
    expect(inferDirection(5, undefined, 'down')).toBe('down')
    expect(inferDirection(5, undefined, undefined)).toBe('up')
    const onChange = vi.fn()
    const metric = { direction: 'up' as const, current: 7, source: { connectorId: 'c', metricKey: 'k' } }
    render(<ProjectGoalsEditor projectId="p1" value={{ goals: [{ id: 'g1', statement: 'A', metric }], guardrails: [] }} onChange={onChange} />)
    fireEvent.change(screen.getByTestId('project-goal-target'), { target: { value: '2' } })
    expect(onChange.mock.calls[0][0].goals[0].metric).toMatchObject({ direction: 'down', target: 2, current: 7 })
  })

  it('a number target also sets metric.target and starts the metric; words stay prose', () => {
    const onChange = vi.fn()
    render(<ProjectGoalsEditor projectId="p1" value={value} onChange={onChange} />)
    fireEvent.change(screen.getAllByTestId('project-goal-target')[0], { target: { value: '80' } })
    expect(onChange.mock.calls[0][0].goals[0]).toMatchObject({ target: '80', metric: { direction: 'up', target: 80 } })
    fireEvent.change(screen.getAllByTestId('project-goal-target')[0], { target: { value: 'all green' } })
    expect(onChange.mock.calls[1][0].goals[0].metric).toBeUndefined()
  })

  it('ADEV-434: linking a data source makes a guardrail enforced and asks for the limit', async () => {
    const onChange = vi.fn()
    const stated = { ...value, guardrails: [{ id: 'r1', statement: 'Stay legal', kind: 'stated' as const }] }
    const { rerender } = render(<ProjectGoalsEditor projectId="p1" value={stated} onChange={onChange} />)
    expect(screen.queryByTestId('project-guardrail-check')).toBeNull()
    const source = within(screen.getByTestId('project-guardrail-source'))
    fireEvent.change(await source.findByLabelText(SOURCE_LABEL), { target: { value: 'c:sentry' } })
    const linked = onChange.mock.calls[0][0].guardrails[0]
    expect(linked).toMatchObject({ kind: 'enforced', check: { type: 'metric', source: { connectorId: 'sentry', metricKey: '' }, op: '<=' } })

    rerender(<ProjectGoalsEditor projectId="p1" value={{ ...value, guardrails: [linked] }} onChange={onChange} />)
    const check = within(screen.getByTestId('project-guardrail-check'))
    for (const label of ['Limit', 'Threshold']) expect(check.getByLabelText(label)).toBeTruthy()
    fireEvent.change(check.getByLabelText('Threshold'), { target: { value: '20' } })
    expect(onChange.mock.calls[1][0].guardrails[0].check).toMatchObject({ type: 'metric', op: '<=', threshold: 20 })
  })

  it('ADEV-434: clearing the data source makes a guardrail stated again', async () => {
    const onChange = vi.fn()
    const rail = { id: 'r1', statement: 'x', kind: 'enforced' as const, check: { type: 'metric' as const, source: { connectorId: 'c', metricKey: '' }, op: '<=' as const, threshold: 1 } }
    render(<ProjectGoalsEditor projectId="p1" value={{ ...value, guardrails: [rail] }} onChange={onChange} />)
    fireEvent.change(await within(screen.getByTestId('project-guardrail-source')).findByLabelText(SOURCE_LABEL), { target: { value: 'none' } })
    expect(onChange.mock.calls[0][0].guardrails[0]).toMatchObject({ kind: 'stated', check: undefined })
  })

  it('withoutDraftIds leaves out a source or check with only half typed', () => {
    const out = withoutDraftIds({
      goals: [{ id: 'g1', statement: 'A', metric: { direction: 'up', source: { connectorId: 'c', metricKey: '' } } }],
      guardrails: [{ id: 'r1', statement: 'B', kind: 'enforced', check: { type: 'metric', source: { connectorId: '', metricKey: 'k' }, op: '<=', threshold: 1 } }],
    }) as { goals: Array<{ metric: object }>; guardrails: Array<{ check?: object }> }
    expect(out.goals[0].metric).toEqual({ direction: 'up' })
    expect(out.guardrails[0].check).toBeUndefined()
  })
})

describe('ProjectGoalsEditor metric block (ADEV-276, ADEV-367)', () => {
  const edit = (goal: object) =>
    render(<ProjectGoalsEditor projectId="p1" value={{ goals: [{ id: 'g1', statement: 'Faster pages', ...goal }], guardrails: [] }} onChange={() => {}} />)

  it('shows the live reading with its source and freshness', async () => {
    edit({ metric: { direction: 'down', source: { connectorId: 'sentry', metricKey: 'p95' }, measuredAt: iso(3), current: 2 } })
    expect(screen.getByTestId('project-goal-current').textContent).toContain('2')
    expect(screen.getByTestId('project-goal-freshness').className).not.toContain('text-danger')
    expect(((await screen.findByLabelText(SOURCE_LABEL)) as HTMLSelectElement).value).toBe('c:sentry')
    expect((screen.getByLabelText('Metric') as HTMLInputElement).value).toBe('p95')
  })

  it('marks an old reading stale', () => {
    edit({ metric: { direction: 'up', source: { connectorId: 'c', metricKey: 'k' }, measuredAt: iso(100), current: 2 } })
    expect(screen.getByTestId('project-goal-freshness').className).toContain('text-danger')
  })

  it('has no read-only reading for a prose goal', () => {
    edit({})
    expect(screen.queryByTestId('project-goal-current')).toBeNull()
  })

  it('ADEV-434: keeps server-written keys when the data source changes, and shows the unit with the reading', async () => {
    const onChange = vi.fn()
    const metric = { direction: 'up' as const, current: 7, unit: '%', measuredAt: iso(1), source: { connectorId: 'c', metricKey: 'k' } }
    render(<ProjectGoalsEditor projectId="p1" value={{ goals: [{ id: 'g1', statement: 'A', metric }], guardrails: [] }} onChange={onChange} />)
    expect(screen.getByTestId('project-goal-current').textContent).toContain('7 %')
    fireEvent.change(await screen.findByLabelText('Metric'), { target: { value: 'k2' } })
    expect(onChange.mock.calls[0][0].goals[0].metric).toEqual({ ...metric, source: { connectorId: 'c', metricKey: 'k2' } })
    expect(screen.queryByTestId('project-goal-metric-baseline')).toBeNull()
  })
})
