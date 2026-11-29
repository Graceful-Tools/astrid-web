/**
 * ADEV-419: GET /api/v1/users/me/unconnected-agent-tasks reports open tasks left
 * assigned to an agent with no connection, keyed by agent email.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

import { agentEmail } from '@/lib/brand/agent-emails'

const GEMINI = agentEmail('gemini')
const count = vi.fn()

vi.mock('@/lib/api-auth-wrapper', () => ({
  withAuth: (_opts: unknown, handler: (req: NextRequest, auth: unknown) => unknown) =>
    (req: NextRequest) => handler(req, { userId: 'u1', source: 'session' }),
}))
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}))
vi.mock('@/lib/ai/assignable-agents', () => ({
  countTasksAssignedToNotConnectedAgents: (...args: unknown[]) => count(...args),
}))

import { GET } from '@/app/api/v1/users/me/unconnected-agent-tasks/route'

describe('GET /api/v1/users/me/unconnected-agent-tasks (ADEV-419)', () => {
  beforeEach(() => count.mockReset())

  it('returns the counts for the signed-in user', async () => {
    count.mockResolvedValue({ [GEMINI]: 3 })
    const res = await (GET as unknown as (r: NextRequest) => Promise<Response>)(
      new NextRequest('http://localhost/api/v1/users/me/unconnected-agent-tasks'),
    )
    expect(res.status).toBe(200)
    expect((await res.json()).counts).toEqual({ [GEMINI]: 3 })
    expect(count).toHaveBeenCalledWith('u1')
  })
})
