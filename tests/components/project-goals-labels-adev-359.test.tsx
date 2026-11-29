/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-359: the goals editor labels every field (measure, target, current) where it can be seen, and
 * lets a goal carry the date its target should be hit.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { respondWithSources } from '../helpers/project-sources-api'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiDelete: vi.fn() }))
vi.mock('@/lib/api', () => api)
vi.mock('@/components/ui/select', () => import('../helpers/native-select'))

import { ProjectGoalsEditor } from '@/components/projects/ProjectGoalsEditor'

const value = {
  goals: [{ id: 'g1', statement: 'Secure builds', measure: 'Insecure packages', target: '0', current: '3' }],
  guardrails: [],
}

describe('ADEV-359 goals editor labels', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    respondWithSources(api)
  })

  it('ADEV-434: asks only for the goal, where to read it from, a target and a date; the value is never typed', async () => {
    render(<ProjectGoalsEditor projectId="p1" value={value} onChange={() => {}} />)
    await screen.findByLabelText('Read it from: data source')
    const labels = Array.from(screen.getByTestId('project-goal-row').querySelectorAll('label')).map(l => l.textContent)
    expect(labels).toEqual(['Goal', 'Read it from: data source', 'Metric', 'Target', 'Target date'])
    // A hand-entered value from before still shows, read-only.
    expect(screen.getByTestId('project-goal-current').textContent).toContain('3')
    // ADEV-475: the source is a choice, never a typed id.
    expect(screen.getByTestId('project-goal-row').querySelectorAll('input')).toHaveLength(4)
  })

  it('sets the target date', () => {
    const onChange = vi.fn()
    render(<ProjectGoalsEditor projectId="p1" value={value} onChange={onChange} />)
    fireEvent.change(screen.getByTestId('project-goal-target-date'), { target: { value: '2026-12-31' } })
    expect(onChange.mock.calls[0][0].goals[0].targetDate).toBe('2026-12-31')
  })
})
