/**
 * GET /api/v1/users/me/unconnected-agent-tasks
 *
 * Open tasks still assigned to an agent that has no connection, keyed by the
 * agent's email (ADEV-419). Drives the "assigned while not connected" flag on
 * the task's assignee row and on the agent row in Settings.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { countTasksAssignedToNotConnectedAgents } from '@/lib/ai/assignable-agents'
import { createLogger } from '@/lib/logger'

const log = createLogger('v1.users.me.unconnected-agent-tasks')

export const GET = withAuth(
  { scopes: ['user:read'], tag: 'v1.users.me.unconnected-agent-tasks' },
  async (_req, auth) => {
    try {
      const counts = await countTasksAssignedToNotConnectedAgents(auth.userId)
      return NextResponse.json({
        counts,
        meta: { apiVersion: 'v1' as const, authSource: auth.source },
      })
    } catch (error) {
      log.error({ err: error }, 'Error counting tasks assigned to unconnected agents')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)
