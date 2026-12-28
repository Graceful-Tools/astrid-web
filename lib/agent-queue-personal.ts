/**
 * One poll for `claude`, answered for the caller's own Claude first and the shared one after it
 * (ADEV-1378). A loop keeps asking the question it asks today, and `agent` in the answer is still
 * the identity it asked for; each task that is a personal agent's says whose with its own `agent`.
 *
 * Split from lib/agent-queue.ts, which builds the queue of ONE identity and is passed in here.
 */
import type { AgentAttentionTask, AgentQueueOptions, AgentQueueResult, AgentQueueTask, AgentRunnable, QueueAgentIdentity } from '@/lib/agent-queue'
import { homeHasWorkVerdicts } from '@/lib/agent-queue-spill'
import { RuntimeBindingDeniedError } from '@/lib/ai/runtime-binding-resolver'
import { agentLocalPart, kindAsked, personalAgentsOfKind } from '@/lib/custom-agents/agents-of-kind'
import type { PersonalAgentRow } from '@/lib/custom-agents/personal-agent'
import { routingNamesAgent } from '@/services/orchestration-policy.service'

type Build = (options: AgentQueueOptions) => Promise<AgentQueueResult>

const identityOf = ({ id, email, name }: PersonalAgentRow): QueueAgentIdentity => ({ id, email, name })

const uniqueBy = <T>(items: T[], key: (item: T) => string): T[] => [...new Map(items.map(item => [key(item), item])).values()]

export async function buildQueueWithPersonalAgents(options: AgentQueueOptions, build: Build): Promise<AgentQueueResult> {
  const mine = await personalAgentsOfKind(options.userId, options.agent)
  if (mine.length === 0) return build(options)

  // The agent's own key: it is that agent and no other.
  const itself = mine.find(agent => agent.id === options.userId)
  if (itself) {
    const own = await build({ ...options, agent: itself.email })
    return { ...own, agent: { ...own.agent, mailbox: kindAsked(options.agent) ?? own.agent.mailbox } }
  }
  if (options.identityOnly) return build(options)

  const personal: Array<{ agent: QueueAgentIdentity; result: AgentQueueResult }> = []
  for (const agent of mine) {
    const result = await buildPersonal(agent, options, build)
    if (result) personal.push({ agent: identityOf(agent), result })
  }

  // Work or a question for one of them is home work, so the shared half looks no further afield.
  const spillListIds = options.spillListIds ?? []
  const busy = personal.some(({ result }) => result.runnable.hasWork)
  const shared = await build(busy ? { ...options, spillListIds: [], includeStanding: false } : options)
  const merged = merge(personal, shared)
  return busy && spillListIds.length > 0 && options.listId
    ? withHomeBoard(merged, spillListIds, options.listId)
    : merged
}

/** One personal agent's own queue, or null on a board bound to a runtime it is not part of. */
async function buildPersonal(agent: PersonalAgentRow, options: AgentQueueOptions, build: Build): Promise<AgentQueueResult | null> {
  // Unassigned work is the shared agent's, as before, unless a routing rule names this one.
  const includeUnassigned = !!options.includeUnassigned && !!options.listId && (await routingNamesAgent(options.listId, agentLocalPart(agent)))
  try {
    // Chat is read once, by the shared half: the same messages would be reported again for each.
    return await build({ ...options, agent: agent.email, includeUnassigned, includeChat: false, spillListIds: [], includeStanding: false })
  } catch (error) {
    if (error instanceof RuntimeBindingDeniedError) return null
    throw error
  }
}

function merge(personal: Array<{ agent: QueueAgentIdentity; result: AgentQueueResult }>, shared: AgentQueueResult): AgentQueueResult {
  const results = [...personal.map(entry => entry.result), shared]
  const mark = <T extends { id: string }>(read: (result: AgentQueueResult) => T[]): T[] => {
    const theirs = personal.flatMap(({ agent, result }) => read(result).map(item => ({ ...item, agent })))
    const taken = new Set(theirs.map(item => item.id))
    return [...theirs, ...read(shared).filter(item => !taken.has(item.id))]
  }
  const queue = mark<AgentQueueTask>(result => result.queue)
  const attention = {
    ...shared.attention,
    tasks: mark<AgentAttentionTask>(result => result.attention.tasks),
    truncated: results.some(result => result.attention.truncated),
  }
  const truncated = results.some(result => result.truncated)
  const reasons: AgentRunnable['reasons'] = []
  if (queue.length > 0) reasons.push('ready')
  if (attention.tasks.length > 0 || attention.messages.length > 0) reasons.push('attention')
  // A board routed to a personal agent answers as that agent sees it: its route, and its Inbox ideas.
  const routed = personal.find(({ result }) => result.orchestrationPolicy?.[0]?.route.reason === 'routed')?.result
  const goals = uniqueBy(results.flatMap(result => result.projectGoals ?? []), goal => JSON.stringify(goal))

  return {
    ...shared,
    ...(routed?.orchestrationPolicy ? { orchestrationPolicy: routed.orchestrationPolicy } : {}),
    ...(routed?.inbox ? { inbox: routed.inbox } : {}),
    empty: queue.length === 0,
    // The explanation comes from the half that holds something back.
    hint: queue.length === 0 ? (results.find(result => result.held.notReadyCount > 0) ?? shared).hint : undefined,
    queue,
    listInstructions: uniqueBy(results.flatMap(result => result.listInstructions), entry => entry.listId),
    held: {
      notDueCount: results.reduce((sum, result) => sum + result.held.notDueCount, 0),
      notReadyCount: results.reduce((sum, result) => sum + result.held.notReadyCount, 0),
      scheduled: results.flatMap(result => result.held.scheduled),
    },
    truncated,
    attention,
    runnable: {
      version: 1,
      hasWork: reasons.length > 0,
      reasons,
      incomplete: truncated || attention.truncated || attention.skipped.length > 0,
    },
    ...(goals.length > 0 ? { projectGoals: goals } : {}),
    personalAgents: personal.map(entry => entry.agent),
  }
}

/** What a caller that named spill boards is told when there was work at home. */
function withHomeBoard(result: AgentQueueResult, spillListIds: string[], listId: string): AgentQueueResult {
  return {
    ...result,
    queue: result.queue.map(task => ({ ...task, board: { listId, home: true } })),
    spill: { boards: homeHasWorkVerdicts(spillListIds, listId) },
  }
}
