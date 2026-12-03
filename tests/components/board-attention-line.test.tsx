/**
 * Stuck task escalation (docs/specs/STUCK_TASK_ESCALATION.md): an Inbox card the server
 * escalated says why, and no other card draws the line.
 */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { BoardAttentionLine } from '@/components/board-attention-line'

const hourAgo = new Date(Date.now() - 3 * 3_600_000)

describe('BoardAttentionLine (stuck task escalation)', () => {
  it('names the reason and how long ago on an escalated Inbox card', () => {
    render(<BoardAttentionLine task={{ completed: false, statusRole: null, attentionReason: 'agent_stalled', attentionAt: hourAgo }} />)
    const line = screen.getByTestId('board-attention-line')
    expect(line.getAttribute('data-attention-reason')).toBe('agent_stalled')
    expect(line.textContent).toContain('Agent stopped without finishing · 3h')
    expect(line.textContent).toContain('Needs you')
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

  it.each([
    ['has left the Inbox', { statusRole: 'ready', attentionReason: 'agent_stalled' }],
    ['is done', { completed: true, statusRole: null, attentionReason: 'agent_stalled' }],
    ['was never escalated', { statusRole: null }],
    ['carries a reason this build does not know', { statusRole: null, attentionReason: 'something_newer' }],
  ])('draws nothing on a card that %s', (_label, task) => {
    render(<BoardAttentionLine task={task} />)
    expect(screen.queryByTestId('board-attention-line')).toBeNull()
  })
})
