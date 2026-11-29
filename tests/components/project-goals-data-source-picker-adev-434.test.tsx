/**
 * @vitest-environment jsdom
 */

/** ADEV-434: "Read it from" is a picker of the project's data sources by name, never a typed ID. */
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ProjectGoalsEditor } from '@/components/projects/ProjectGoalsEditor'

const value = {
  goals: [{ id: 'g1', statement: 'Fast', metric: { direction: 'up' as const, source: { connectorId: 'c1', metricKey: 'p95' } } }],
  guardrails: [{ id: 'r1', statement: 'Cheap', kind: 'stated' as const }],
}

describe('ADEV-434 data source picker', () => {
  it('shows the data source by name in a select, not its id in a text box', () => {
    render(<ProjectGoalsEditor value={value} onChange={() => {}} dataSources={[{ id: 'c1', name: 'Sentry' }]} />)
    expect(screen.getAllByTestId('project-data-source-select')[0].textContent).toContain('Sentry')
    expect(screen.queryByDisplayValue('c1')).toBeNull()
    // The metric stays a key field: the contract has no way to list a source's metrics.
    expect((screen.getAllByLabelText('Metric')[0] as HTMLInputElement).value).toBe('p95')
  })

  it('offers to add a data source when the project has none', () => {
    render(<ProjectGoalsEditor value={{ goals: [{ id: 'g1', statement: 'A' }], guardrails: [] }} onChange={() => {}} dataSources={[]} />)
    expect(screen.getByTestId('project-data-source-none').textContent).toBe('Add a data source below')
    expect(screen.queryByTestId('project-data-source-select')).toBeNull()
  })

  it('falls back to a plain field when the data sources cannot be read', () => {
    render(<ProjectGoalsEditor value={value} onChange={() => {}} dataSources={null} />)
    expect((screen.getAllByLabelText('Read it from: data source')[0] as HTMLInputElement).value).toBe('c1')
  })
})
