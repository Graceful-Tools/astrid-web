/**
 * GET/PUT /api/v1/users/me/agent-modes
 *
 * Which runtime each of the caller's agents uses: `api` (this server calls the
 * provider on the caller's key) or `polling` (the caller's own harness works the
 * agent's queue). See lib/ai/agent-execution-mode.ts for the resolution rules.
 *
 * Stored alongside the API keys in `User.mcpSettings`, so switching an agent to
 * polling never discards the key that brings it back.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import {
  getAgentExecutionModes,
  isAgentExecutionMode,
  isModeLockedToPolling,
  pollableMailboxes,
  isMessagesMode,
  setAgentExecutionMode,
  AGENT_EXECUTION_MODES,
} from '@/lib/ai/agent-execution-mode'
import { AGENT_MAILBOXES, agentEmail } from '@/lib/brand/agent-emails'
import { chooseMessagesMode, offeredMessagesMode } from '@/lib/messages-choice'
import { messagesServiceBindingId } from '@/lib/messages-service-setting'
import { removeAgentFromOwnedLists } from '@/lib/ai/agent-list-membership'
import { loadAgentLastWorkedAt } from '@/services/agent-presence.service'
import { giveAssignedToMeFilter } from '@/services/assigned-to-me-filter.service'
import { createLogger } from '@/lib/logger'

const log = createLogger('v1.users.me.agent-modes')

/** Who answers Messages rides in `modes` as `astrid`, only where the choice is offered (ADEV-1284). */
async function withMessagesMode(userId: string, modes: Record<string, string>): Promise<Record<string, string>> {
  const messages = await offeredMessagesMode(userId)
  return messages ? { ...modes, [AGENT_MAILBOXES.astrid]: messages } : modes
}

function describeAgents(modes: Record<string, string>) {
  return pollableMailboxes().map(mailbox => ({
    mailbox,
    email: agentEmail(mailbox),
    mode: modes[mailbox],
    // A locked agent still appears — it is in the user's list like any other,
    // and hiding it would make its behaviour unexplainable.
    locked: isModeLockedToPolling(mailbox),
  }))
}

export const GET = withAuth(
  { scopes: ['user:read'], tag: 'v1.users.me.agent-modes' },
  async (_req, auth) => {
    try {
      const [modes, lastWorkedAt] = await Promise.all([
        getAgentExecutionModes(auth.userId),
        // Evidence that a connection of the user works as each agent (ADEV-437).
        loadAgentLastWorkedAt(auth.userId).catch(() => ({} as Record<string, string>)),
      ])
      return NextResponse.json({
        agents: describeAgents(modes),
        modes: await withMessagesMode(auth.userId, modes),
        // This deployment's own service answers everyone's Messages (ADEV-1377). Absent when off.
        ...(messagesServiceBindingId() ? { messagesAnsweredBy: 'service' as const } : {}),
        lastWorkedAt,
        meta: { apiVersion: 'v1' as const, authSource: auth.source },
      })
    } catch (error) {
      log.error({ err: error }, 'Error fetching agent modes')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)

/**
 * PUT rather than PATCH: setting one agent's mode is an idempotent replacement,
 * and PUT is what lib/api's `apiPut` speaks — which is what keeps the settings
 * toggle on the client API layer (and its offline queue) instead of a raw fetch.
 */
export const PUT = withAuth(
  { scopes: ['user:write'], tag: 'v1.users.me.agent-modes' },
  async (req, auth) => {
    try {
      const body = await req.json()
      const { agent, mode } = body ?? {}

      if (typeof agent !== 'string' || !agent.trim()) {
        return NextResponse.json({ error: 'agent is required' }, { status: 400 })
      }
      if (!isAgentExecutionMode(mode)) {
        return NextResponse.json(
          { error: `mode must be one of: ${AGENT_EXECUTION_MODES.join(', ')}` },
          { status: 400 }
        )
      }

      const mailbox = agent.trim().toLowerCase()
      const isMessages = mailbox === AGENT_MAILBOXES.astrid
      if (isMessages) {
        if (!isMessagesMode(mode)) {
          return NextResponse.json({ error: 'mode for Messages must be one of: api, polling' }, { status: 400 })
        }
        if (!(await chooseMessagesMode(auth.userId, mode))) {
          return NextResponse.json({ error: 'This choice is not available for your account' }, { status: 403 })
        }
      }
      const modes = isMessages
        ? await getAgentExecutionModes(auth.userId)
        : await setAgentExecutionMode(auth.userId, mailbox, mode)

      // Turning an agent off takes it out of this user's lists (ADEV-1184).
      if (mode === 'off') await removeAgentFromOwnedLists({ id: auth.userId, name: auth.user.name }, mailbox)
      // Who answers Messages gives nobody tasks, so that choice turns on no agent (ADEV-1743).
      else if (!isMessages) await giveAssignedToMeFilter(auth.userId)

      return NextResponse.json({
        agents: describeAgents(modes),
        modes: await withMessagesMode(auth.userId, modes),
        meta: { apiVersion: 'v1' as const, authSource: auth.source },
      })
    } catch (error) {
      // setAgentExecutionMode throws for an unknown or locked agent — a caller
      // error, not a server one, and the message says which.
      const message = error instanceof Error ? error.message : 'Internal server error'
      if (message.includes('Unknown agent') || message.includes('no API mode')) {
        return NextResponse.json({ error: message }, { status: 400 })
      }
      log.error({ err: error }, 'Error updating agent mode')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)
