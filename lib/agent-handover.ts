/**
 * One agent handing its task to another on the same list (ADEV-1380, docs/specs/TEAM_AGENTS.md).
 *
 * Pure: the request, the comment and the guard's arithmetic. The I/O is
 * services/agent-task-handover.service.ts. "Hand over" is this whole task changing agents; the other
 * form of the same route files a second task on another list (services/task-handoff.service.ts).
 */

/** Every handover comment starts with this. The next agent starts a new attempt, so it also ends an older AWAITING-DEPLOY. */
export const AGENT_HANDOVER_MARKER = '🤝 Handed over'

/**
 * How many times agents may pass one task on before a person has to act. Two rounds of build and
 * review: enough for "please fix this", and short of two agents disagreeing all night.
 */
export const AGENT_HANDOVER_LIMIT = 4

const MAX_NOTE_LENGTH = 10_000

export interface AgentHandoverRequest {
  /** The next agent: its id, its address, or the part of the address before the @. */
  toAgent: string
  finished: string
  next: string
  /** Which agent is handing over, when a person's key makes the call. As on the claim route. */
  agentMailbox?: string
  workerId?: string
}

/** The request, or the sentence that says what is wrong with it. */
export function parseAgentHandover(body: Record<string, unknown>): AgentHandoverRequest | string {
  if (body.targetListId !== undefined || body.title !== undefined) {
    return 'Send toAgent to hand this task to another agent, or targetListId and title to file its other half on another list, not both'
  }
  const text = (key: string) => (typeof body[key] === 'string' ? (body[key] as string).trim() : '')
  const toAgent = text('toAgent')
  if (!toAgent) return 'toAgent is required'
  for (const key of ['finished', 'next'] as const) {
    if (!text(key)) return `${key} is required: say what you finished and what is next`
    if (text(key).length > MAX_NOTE_LENGTH) return `${key} must be at most ${MAX_NOTE_LENGTH} characters`
  }
  return {
    toAgent,
    finished: text('finished'),
    next: text('next'),
    ...(text('agentMailbox') ? { agentMailbox: text('agentMailbox') } : {}),
    ...(text('workerId') ? { workerId: text('workerId') } : {}),
  }
}

/** Who had it, what they finished, what is next, and, when the guard stopped it, why a person has it. */
export function agentHandoverComment(args: {
  from: string
  to: string
  finished: string
  next: string
  /** The guard stopped this one: it went to a person instead of to `to`. */
  stopped?: boolean
}): string {
  const { from, to, finished, next, stopped } = args
  const headline = stopped
    ? `${AGENT_HANDOVER_MARKER} to a person. ${from} wanted to pass this to ${to}, but agents have already passed it on ${AGENT_HANDOVER_LIMIT} times with nobody else stepping in. Reply here and send it back to Ready when it is clear what should happen next.`
    : `${AGENT_HANDOVER_MARKER} from ${from} to ${to}.`
  return `${headline}\n\n**Finished**\n\n${finished}\n\n**Next**\n\n${next}`
}
