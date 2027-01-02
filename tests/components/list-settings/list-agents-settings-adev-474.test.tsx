/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-474 — the Agents tab of list settings: goals and guardrails saved as you go against the list's
 * project, a line when the project is shared, then the agent settings moved from Admin.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { ListAgentsSettings } from '@/components/list-settings/ListAgentsSettings'
import type { TaskList } from '@/types/task'

const save = vi.fn(async (value: unknown) => value)
let lists: Array<{ id: string; projectId: string | null }> | null = []

// Stable references, like the hook's cache: a fresh object per render would re-run the load effect forever.
const storedState = { goals: [], guardrails: [], canEdit: true, workByGoal: {} }
const listSave = vi.fn(async (value: unknown) => value)
const aloneState = { ...storedState, projectId: null }
vi.mock('@/hooks/use-project-goals', () => ({
  useProjectGoals: (projectId: string | null) => ({ state: projectId ? storedState : undefined, save }),
  useListGoals: (listId: string | null) => ({ state: listId ? aloneState : undefined, save: listSave }),
}))
vi.mock('@/hooks/use-user-lists', () => ({ useUserLists: () => ({ lists, reload: vi.fn() }) }))
vi.mock('@/components/projects/ProjectGoalsEditor', () => ({
  withoutDraftIds: (value: unknown) => value,
  ProjectGoalsEditor: ({ onChange }: { onChange: (value: unknown) => void }) => (
    <button data-testid="edit-goals" onClick={() => onChange({ goals: [{ id: 'g1', statement: 'Ship' }], guardrails: [] })} />
  ),
}))
vi.mock('@/components/list-admin/ListAiAgentSection', () => ({ ListAiAgentSection: () => <div data-testid="ai-agent" /> }))
vi.mock('@/components/list-admin/AgentInstructionsSection', () => ({ AgentInstructionsSection: () => <div data-testid="instructions" /> }))
vi.mock('@/components/list-admin/OrchestrationPolicySection', () => ({
  default: ({ parts }: { parts?: string[] }) => <div data-testid={`policy-${(parts ?? []).join('+')}`} />,
}))

const inProject = { id: 'l1', name: 'Build', projectId: 'p1' } as unknown as TaskList
const alone = { id: 'l1', name: 'Build', projectId: null } as unknown as TaskList

describe('ADEV-474 Agents tab', () => {
  beforeEach(() => {
    save.mockClear()
    listSave.mockClear()
    lists = []
    vi.useRealTimers()
  })

  it('ADEV-474: a list in a project shows goals, the judged policy, then the agent settings', async () => {
    render(<ListAgentsSettings list={inProject} canEditSettings onUpdate={() => {}} />)
    expect(screen.getByTestId('list-agents-goals')).toBeTruthy()
    expect(await screen.findByTestId('policy-tradeoff')).toBeTruthy()
    expect(await screen.findByTestId('policy-agents')).toBeTruthy()
    expect(screen.getByTestId('ai-agent')).toBeTruthy()
    // ADEV-530: the description is Admin's now, and the project, columns and rows lead.
    expect(screen.queryByTestId('instructions')).toBeNull()
    expect(screen.getByTestId('list-board-statuses')).toBeTruthy()
    // Board rows load lazily (bundle budget), so they arrive after the first paint.
    expect(await screen.findByTestId('list-board-rows')).toBeTruthy()
    const order = [screen.getByTestId('list-board-statuses'), screen.getByTestId('list-board-rows'), screen.getByTestId('list-agents-goals'), screen.getByTestId('ai-agent')]
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it('ADEV-474: says the goals are shared when other lists are in the project', () => {
    lists = [{ id: 'l1', projectId: 'p1' }, { id: 'l2', projectId: 'p1' }, { id: 'l3', projectId: 'p1' }, { id: 'x', projectId: 'p2' }]
    render(<ListAgentsSettings list={inProject} canEditSettings onUpdate={() => {}} />)
    expect(screen.getByTestId('list-agents-goals-shared').textContent).toContain('2')
  })

  it('ADEV-476: a list with no project shows the same goals editor, empty, with no project mentioned', async () => {
    render(<ListAgentsSettings list={alone} canEditSettings onUpdate={() => {}} />)
    expect(screen.getByTestId('list-agents-goals')).toBeTruthy()
    expect(screen.getByTestId('edit-goals')).toBeTruthy()
    // ADEV-1684: core gives it no "How ideas are judged", so the policy keeps its trade-off part.
    expect(await screen.findByTestId('policy-agents+tradeoff')).toBeTruthy()
    expect(screen.queryByTestId('list-agents-judged')).toBeNull()
    expect(screen.queryByTestId('list-agents-goals-shared')).toBeNull()
    expect(screen.getByTestId('ai-agent')).toBeTruthy()
  })

  it('ADEV-476: a project-less list saves through the list, not a project', async () => {
    vi.useFakeTimers()
    render(<ListAgentsSettings list={alone} canEditSettings onUpdate={() => {}} />)
    screen.getByTestId('edit-goals').click()
    await act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    expect(listSave).toHaveBeenCalledWith({ goals: [{ id: 'g1', statement: 'Ship' }], guardrails: [] })
    expect(save).not.toHaveBeenCalled()
  })

  it('ADEV-476: a project-less list shows a non-admin no editor, since nothing is stated and they cannot save', () => {
    render(<ListAgentsSettings list={alone} canEditSettings={false} onUpdate={() => {}} />)
    expect(screen.queryByTestId('list-agents-goals')).toBeNull()
  })

  it('ADEV-474: an edit saves against the project after a pause', async () => {
    vi.useFakeTimers()
    render(<ListAgentsSettings list={inProject} canEditSettings onUpdate={() => {}} />)
    screen.getByTestId('edit-goals').click()
    expect(save).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    expect(save).toHaveBeenCalledWith({ goals: [{ id: 'g1', statement: 'Ship' }], guardrails: [] })
  })
})
