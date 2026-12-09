/**
 * ADEV-743 / ADEV-744: a board card's status notes (completed-on pill, question pill, working
 * note, escalation note) sit in the meta row beside the id, never on a line of their own under
 * the title. Same order as iOS BoardCardMeta: id, status note, date.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { BoardCard } from '@/components/board-card'
import { buildTask } from '../fixtures/domain'
import type { Task } from '@/types/task'

// An id shows only on a card whose task is in a project.
const inProject = [{ id: 'l1', name: 'P', projectId: 'p1' }] as unknown as Task['lists']

function renderCard(task: Task, isDone = false) {
  return render(
    <BoardCard
      task={task}
      lists={[]}
      currentListId="list-1"
      isSelected={false}
      isDone={isDone}
      onActivate={() => {}}
      onToggleComplete={() => {}}
    />,
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 9, 13))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('BoardCard inline status (ADEV-743, ADEV-744)', () => {
  it('ADEV-744: a Done card draws "✓ on <date>" in the same row as its id', () => {
    renderCard(buildTask({ lists: inProject, identifier: 'ADEV-740', completed: true, completedAt: new Date(2026, 11, 9, 12) }), true)
    const pill = screen.getByTestId('board-card-completed-on')
    const id = screen.getByText('ADEV-740')
    expect(pill.parentElement).toBe(id.parentElement)
    expect(id.parentElement!.firstElementChild).toBe(id)
  })

  it('ADEV-743: a question pill is in the id row, not under the title', () => {
    renderCard(buildTask({ lists: inProject, identifier: 'ADEV-1', statusRole: 'ready', attentionReason: 'agent_question', attentionAt: new Date(2026, 11, 9, 12) } as Partial<Task>))
    const pill = screen.getByTestId('board-attention-line')
    expect(pill.parentElement).toBe(screen.getByText('ADEV-1').parentElement)
  })

  it('ADEV-743: an escalation note is in the id row too', () => {
    renderCard(buildTask({ lists: inProject, identifier: 'ADEV-2', statusRole: null, attentionReason: 'agent_stalled', attentionAt: new Date(2026, 11, 9, 12) } as Partial<Task>))
    const line = screen.getByTestId('board-attention-line')
    expect(line.parentElement).toBe(screen.getByText('ADEV-2').parentElement)
  })
})
