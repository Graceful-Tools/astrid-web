/**
 * ADEV-792: a task that starts waiting on a person tells that person once, by web push, naming who
 * is waiting and the first line of the question. Never the person's own write, never an agent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { questionFirstLine } from '@/lib/task-attention'

const m = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  taskFindUnique: vi.fn(),
  send: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: { user: { findUnique: m.userFindUnique }, task: { findUnique: m.taskFindUnique } },
}))
vi.mock('@/lib/push-notification-service', () => ({
  PushNotificationService: class {
    sendLocalizedNotification = m.send
  },
}))

const t = (key: string, vars?: Record<string, string>) => `${key}:${vars?.name ?? ''}`

function users({ isAIAgent, enablePushReminders }: { isAIAgent: boolean; enablePushReminders: boolean }) {
  m.userFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    where.id === 'jon' ? { isAIAgent, reminderSettings: { enablePushReminders } } : { name: 'Claude' })
}

beforeEach(() => {
  vi.clearAllMocks()
  m.taskFindUnique.mockResolvedValue({ title: 'Ship it', comments: [{ content: 'Allow `make-brand-variant.sh`?\nIt writes files.' }] })
  m.send.mockResolvedValue(undefined)
  users({ isAIAgent: false, enablePushReminders: true })
})

describe('pushWaitingOnPerson (ADEV-792)', () => {
  it('sends exactly one push to the person, with the question and a link to the task', async () => {
    const { pushWaitingOnPerson } = await import('@/services/task-attention.service')

    expect(await pushWaitingOnPerson({ taskId: 'task-1', targetId: 'jon', actorId: 'agent-1' })).toBe(true)

    expect(m.send).toHaveBeenCalledTimes(1)
    const [to, build] = m.send.mock.calls[0]
    expect(to).toBe('jon')
    const payload = build(t)
    expect(payload.title).toBe('push.waitingTitle:Claude')
    expect(payload.body).toBe('Allow `make-brand-variant.sh`?')
    expect(payload.data).toMatchObject({ taskId: 'task-1', url: '/tasks/task-1' })
  })

  it('sends nothing for a person\'s own write', async () => {
    const { pushWaitingOnPerson } = await import('@/services/task-attention.service')
    expect(await pushWaitingOnPerson({ taskId: 'task-1', targetId: 'jon', actorId: 'jon' })).toBe(false)
    expect(m.send).not.toHaveBeenCalled()
  })

  it('sends nothing to an agent', async () => {
    users({ isAIAgent: true, enablePushReminders: true })
    const { pushWaitingOnPerson } = await import('@/services/task-attention.service')
    expect(await pushWaitingOnPerson({ taskId: 'task-1', targetId: 'jon', actorId: 'agent-1' })).toBe(false)
    expect(m.send).not.toHaveBeenCalled()
  })

  it('respects a person who turned push off', async () => {
    users({ isAIAgent: false, enablePushReminders: false })
    const { pushWaitingOnPerson } = await import('@/services/task-attention.service')
    expect(await pushWaitingOnPerson({ taskId: 'task-1', targetId: 'jon', actorId: 'agent-1' })).toBe(false)
    expect(m.send).not.toHaveBeenCalled()
  })

  it('falls back to the task title when the agent left no comment', async () => {
    m.taskFindUnique.mockResolvedValue({ title: 'Ship it', comments: [] })
    const { pushWaitingOnPerson } = await import('@/services/task-attention.service')
    await pushWaitingOnPerson({ taskId: 'task-1', targetId: 'jon', actorId: null })
    expect(m.send.mock.calls[0][1](t).body).toBe('Ship it')
  })
})

describe('pushIfHandedBack (ADEV-792)', () => {
  const after = { id: 'task-1', assigneeId: 'jon', attentionReason: 'agent_question', attentionAt: '2026-12-10T10:00:00Z' }

  it('pushes once when the update newly set agent_question', async () => {
    const { pushIfHandedBack } = await import('@/services/task-attention.service')
    await pushIfHandedBack({ attentionAt: null }, after, 'agent-1')
    expect(m.send).toHaveBeenCalledTimes(1)
  })

  it('does not push for a write that leaves the attention unchanged or clears it', async () => {
    const { pushIfHandedBack } = await import('@/services/task-attention.service')
    await pushIfHandedBack({ attentionAt: after.attentionAt }, after, 'agent-1')
    await pushIfHandedBack({ attentionAt: null }, { ...after, attentionReason: null }, 'agent-1')
    expect(m.send).not.toHaveBeenCalled()
  })

  it('does not push for the person\'s own write', async () => {
    const { pushIfHandedBack } = await import('@/services/task-attention.service')
    await pushIfHandedBack({ attentionAt: null }, after, 'jon')
    expect(m.send).not.toHaveBeenCalled()
  })
})

describe('questionFirstLine (ADEV-792)', () => {
  it('takes the first non-empty line without markdown markers and trims long ones', () => {
    expect(questionFirstLine('\n## Decision: pick one\nmore')).toBe('Decision: pick one')
    expect(questionFirstLine('x'.repeat(300))?.length).toBe(140)
    expect(questionFirstLine('  ')).toBeNull()
  })
})
