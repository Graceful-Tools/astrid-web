/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-367 (web half of ADEV-365): goals and guardrails are numbered cards with every field labeled.
 * Also carries the editor's metric and live-reading behaviour (ADEV-276) that the board strip used to show.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { ProjectGoalsEditor, withoutDraftIds } from '@/components/projects/ProjectGoalsEditor'

const HOUR = 3_600_000
const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR).toISOString()

const value = {
  goals: [
    { id: 'g1', statement: 'One' },
    { id: 'g2', statement: 'Two' },
  ],
  guardrails: [{ id: 'r1', statement: 'Stay legal', kind: 'enforced' as const }],
}

describe('ADEV-367 goals editor cards', () => {
  it('numbers each goal and guardrail card', () => {
    render(<ProjectGoalsEditor value={value} onChange={() => {}} />)
    expect(screen.getAllByTestId('project-goal-card-title').map(e => e.textContent)).toEqual(['Goal 1', 'Goal 2'])
    expect(screen.getAllByTestId('project-guardrail-card-title').map(e => e.textContent)).toEqual(['Guardrail 1'])
  })

  it('labels the goal fields', () => {
    render(<ProjectGoalsEditor value={value} onChange={() => {}} />)
    const labels = Array.from(screen.getAllByTestId('project-goal-row')[0].querySelectorAll('label')).map(l => l.textContent)
    for (const label of ['Goal', 'Measure', 'From: metric connector', 'From: metric key', 'Better when', 'Target', 'Unit', 'Target date', 'Current']) {
      expect(labels).toContain(label)
    }
  })

  it('a number target also sets metric.target and starts the metric; words stay prose', () => {
    const onChange = vi.fn()
    render(<ProjectGoalsEditor value={value} onChange={onChange} />)
    fireEvent.change(screen.getAllByTestId('project-goal-target')[0], { target: { value: '80' } })
    expect(onChange.mock.calls[0][0].goals[0]).toMatchObject({ target: '80', metric: { direction: 'up', target: 80 } })
    fireEvent.change(screen.getAllByTestId('project-goal-target')[0], { target: { value: 'all green' } })
    expect(onChange.mock.calls[1][0].goals[0].metric).toBeUndefined()
  })

  it('labels the enforced guardrail check and writes a metric check', () => {
    const onChange = vi.fn()
    render(<ProjectGoalsEditor value={value} onChange={onChange} />)
    const check = within(screen.getByTestId('project-guardrail-check'))
    for (const label of ['Measure: connector', 'Measure: key', 'Limit', 'Threshold', 'Unit']) expect(check.getByLabelText(label)).toBeTruthy()
    fireEvent.change(check.getByLabelText('Threshold'), { target: { value: '20' } })
    expect(onChange.mock.calls[0][0].guardrails[0].check).toMatchObject({ type: 'metric', op: '<=', threshold: 20 })
  })

  it('shows no check fields for a stated guardrail', () => {
    render(<ProjectGoalsEditor value={{ ...value, guardrails: [{ id: 'r1', statement: 'x', kind: 'stated' }] }} onChange={() => {}} />)
    expect(screen.queryByTestId('project-guardrail-check')).toBeNull()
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
    render(<ProjectGoalsEditor value={{ goals: [{ id: 'g1', statement: 'Faster pages', ...goal }], guardrails: [] }} onChange={() => {}} />)

  it('shows the live reading with its source and freshness', () => {
    edit({ metric: { direction: 'down', source: { connectorId: 'sentry', metricKey: 'p95' }, measuredAt: iso(3), current: 2 } })
    expect(screen.getByTestId('project-goal-current').textContent).toContain('2')
    expect(screen.getByTestId('project-goal-freshness').className).not.toContain('text-danger')
    expect((screen.getByLabelText('From: metric connector') as HTMLInputElement).value).toBe('sentry')
    expect((screen.getByLabelText('From: metric key') as HTMLInputElement).value).toBe('p95')
  })

  it('marks an old reading stale', () => {
    edit({ metric: { direction: 'up', source: { connectorId: 'c', metricKey: 'k' }, measuredAt: iso(100), current: 2 } })
    expect(screen.getByTestId('project-goal-freshness').className).toContain('text-danger')
  })

  it('has no read-only reading for a prose goal', () => {
    edit({})
    expect(screen.queryByTestId('project-goal-current')).toBeNull()
  })

  it('edits the metric, keeping server-written keys, and clears it', () => {
    const onChange = vi.fn()
    const metric = { direction: 'up' as const, current: 7, measuredAt: iso(1), source: { connectorId: 'c', metricKey: 'k' } }
    const { rerender } = render(
      <ProjectGoalsEditor value={{ goals: [{ id: 'g1', statement: 'A' }], guardrails: [] }} onChange={onChange} />,
    )
    // Entering a unit starts the metric; there is no separate step.
    fireEvent.change(screen.getByTestId('project-goal-unit'), { target: { value: '%' } })
    expect(onChange.mock.calls[0][0].goals[0].metric).toEqual({ direction: 'up', unit: '%' })

    rerender(<ProjectGoalsEditor value={{ goals: [{ id: 'g1', statement: 'A', metric }], guardrails: [] }} onChange={onChange} />)
    fireEvent.change(screen.getByTestId('project-goal-metric-baseline'), { target: { value: '3' } })
    expect(onChange.mock.calls[1][0].goals[0].metric).toEqual({ ...metric, baseline: 3 })

    fireEvent.click(screen.getByTestId('project-goal-remove-metric'))
    expect(onChange.mock.calls[2][0].goals[0].metric).toBeNull()
  })
})
