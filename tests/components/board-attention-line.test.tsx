/**
 * Stuck task escalation (docs/specs/STUCK_TASK_ESCALATION.md): an Inbox card the server
 * escalated says why, and no other card draws the line.
 */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { BoardAttentionLine } from '@/components/board-attention-line'

const hourAgo = new Date(Date.now() - 3 * 3_600_000)

describe('BoardAttentionLine (stuck task escalation)', () => {
  it('ADEV-1118: a stalled agent is a short light grey pill with no age and no icon, the same in every theme', () => {
    render(<BoardAttentionLine task={{ completed: false, statusRole: null, attentionReason: 'agent_stalled', attentionAt: hourAgo }} />)
    const pill = screen.getByTestId('board-attention-line')
    expect(pill.getAttribute('data-attention-reason')).toBe('agent_stalled')
    expect(pill.textContent).toBe('Agent left task unfinished')
    expect(pill.querySelector('svg')).toBeNull()
    expect(pill.className).toContain('rounded-full')
    expect(pill.className.split(' ')).toContain('light')
    expect(pill.className).toContain('bg-theme-secondary')
    expect(pill.className).not.toContain('dark:')
  })

  it('drops the separator when the row carries no time', () => {
    render(<BoardAttentionLine task={{ completed: false, statusRole: null, attentionReason: 'agent_wake_capped' }} />)
    expect(screen.getByTestId('board-attention-line').textContent).toMatch(/Agents kept waking each other$/)
  })

  it('ADEV-539: a question is a "New question" pill that names neither asker nor addressee', () => {
    render(<BoardAttentionLine task={{ completed: false, statusRole: null, attentionReason: 'agent_question', attentionAt: hourAgo }} />)
    const pill = screen.getByTestId('board-attention-line')
    expect(pill.getAttribute('data-attention-reason')).toBe('agent_question')
    expect(pill.textContent).toBe('New question')
  })

  it('ADEV-647: the assignee of a Ready card an agent handed over sees "Waiting on you · 3h"; anyone else "New question"', () => {
    const task = { completed: false, statusRole: 'ready', attentionReason: 'agent_question', attentionAt: hourAgo, assigneeId: 'jon' }
    const { unmount } = render(<BoardAttentionLine task={task} currentUserId="jon" />)
    expect(screen.getByTestId('board-attention-line').textContent).toBe('Waiting on you · 3h')
    unmount()
    render(<BoardAttentionLine task={task} currentUserId="amy" />)
    expect(screen.getByTestId('board-attention-line').textContent).toBe('New question')
  })

  it.each([
    ['has left the Inbox', { statusRole: 'doing', attentionReason: 'agent_stalled' }],
    ['is done', { completed: true, statusRole: null, attentionReason: 'agent_stalled' }],
    ['was never escalated', { statusRole: null }],
    ['carries a reason this build does not know', { statusRole: null, attentionReason: 'something_newer' }],
  ])('draws nothing on a card that %s', (_label, task) => {
    render(<BoardAttentionLine task={task} />)
    expect(screen.queryByTestId('board-attention-line')).toBeNull()
  })
})
