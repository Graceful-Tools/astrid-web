/**
 * ADEV-661 — two TaskAssigneeLabel mounts make one request, not one each.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

const apiGet = vi.fn()
vi.mock('@/lib/api', () => ({ apiGet: (...a: unknown[]) => apiGet(...a) }))
vi.mock('@/hooks/use-sse-subscription', () => ({ useSSESubscription: vi.fn() }))
vi.mock('@/lib/i18n/client', () => ({ useTranslations: () => ({ t: (k: string) => k }) }))

import { TaskAssigneeLabel } from '@/components/task-detail/TaskAssigneeLabel'
import { resetUnconnectedAgentTaskCountsCache } from '@/hooks/use-unconnected-agent-task-counts'
import { BRAND } from '@/lib/brand/config'
import type { Task } from '@/types/task'

const AGENT_EMAIL = `claude@${BRAND.agentEmailDomain}`

const task = {
  id: 't1',
  completed: false,
  assignee: { id: 'a', email: AGENT_EMAIL, name: 'Claude', isAIAgent: true },
} as unknown as Task

describe('useUnconnectedAgentTaskCounts (ADEV-661)', () => {
  beforeEach(() => {
    resetUnconnectedAgentTaskCountsCache()
    apiGet.mockReset()
    apiGet.mockResolvedValue({ json: async () => ({ counts: { [AGENT_EMAIL]: 2 } }) })
  })

  it('shares one request across two mounts, and across a later remount', async () => {
    const { unmount } = render(<><TaskAssigneeLabel task={task} /><TaskAssigneeLabel task={task} /></>)
    await waitFor(() => expect(screen.getAllByTestId('task-assignee-not-connected')).toHaveLength(2))
    unmount()
    render(<TaskAssigneeLabel task={task} />)
    await waitFor(() => expect(screen.getByTestId('task-assignee-not-connected')).toBeTruthy())
    expect(apiGet).toHaveBeenCalledTimes(1)
  })
})
