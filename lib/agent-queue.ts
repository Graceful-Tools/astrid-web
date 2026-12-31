/**
 * What a polling harness may work right now.
 *
 * The query behind `GET /api/v1/agent-queue` and the `get_agent_queue` MCP tool.
 * It lives here rather than in the route for the reason the service-layer ratchet
 * states: this is data access with RULES attached — who may see a task, which
 * tasks count as queued — and rules in a route file are rules nothing else can
 * reuse and no test can reach without HTTP.
 *
 * The predicates themselves come from lib/ready-queue-scope.ts, shared with
 * scripts/ready-tasks.ts. A second copy of "may a loop take this?" would drift,
 * and the drift would be silent: a wrong answer here looks exactly like a quiet
 * day on the board.
 */

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getTaskUrl } from '@/lib/base-url'
import { listsShownToEach } from '@/lib/hidden-task-lists'
import { onListWhere } from '@/lib/list-people'
import { READY_STATUS_ROLE } from '@/lib/task-status'
import { TESTING_STATUS_ROLE } from '@/lib/board-presets'
import {
  agentEmail,
  agentMailboxFromEmail,
  isBrandAgentEmail,
  isCustomAgentEmail,
} from '@/lib/brand/agent-emails'
import { buildQueueWithPersonalAgents } from '@/lib/agent-queue-personal'
import { isPersonalAgent, personalAgentOwnerId } from '@/lib/custom-agents/personal-agent'
import { awaitsAgentReply } from '@/lib/ready-queue-scope'
import { PAGE_LIMIT, selectAgentQueueTasks } from '@/lib/agent-queue-due-first'
import { isModeLockedToPolling, pollableMailboxes } from '@/lib/ai/agent-execution-mode'
import { RuntimeBindingDeniedError, resolveAgentRuntime } from '@/lib/ai/runtime-binding-resolver'
import { agentExecutionModeHonorOffEnabled, runtimeBindingResolverEnabled } from '@/lib/env'
import { pilotQueueScope } from '@/lib/runtime-binding/task-runtime'
import { collectListInstructions, LIST_INSTRUCTIONS_MAX_CHARS, type AgentListInstructions } from '@/lib/agent-queue-list-instructions'
import { listPolicyForAgent, type AgentListPolicyView } from '@/services/orchestration-policy.service'
import { collectProjectGoals, type AgentProjectGoals } from '@/lib/agent-queue-project-goals'
import { agentOffHint, emptyQueueHint, nothingAssignedHint } from '@/lib/agent-queue-hints'
import { emptyAgentQueue } from '@/lib/agent-queue-empty'
import { pendingAgentAnswer, pendingAgentHandback, type AgentResumeContext } from '@/lib/agent-handback'
import { loadRequestedFrom, type RequestedFrom } from '@/lib/handoff-origin'
import { buildInboxIdeas,type AgentInbox } from '@/lib/inbox-ideas'
import { ATTENTION_LIMIT, excerpt, unansweredChatMessages } from '@/lib/agent-queue-chat'
import { resolveStanding, type StandingVerdict } from '@/lib/agent-queue-standing'
import { homeHasWorkVerdicts, resolveSpill, withinCapabilities, type SpillVerdict } from '@/lib/agent-queue-spill'

// ATTENTION_LIMIT (lib/agent-queue-chat.ts): how much unanswered conversation one poll reports.
// Smaller than PAGE_LIMIT on purpose. The queue is work to DO and must be complete or visibly
// truncated; the inbox is things said to the agent, and a poll that drags every comment on every
// task it has ever been assigned would make a quiet tick expensive, which is the property that
// makes the scheduled loop affordable at all.

export interface QueueAgentIdentity { id: string; email: string; name: string | null }

export interface AgentQueueTask {
  /** Whose task it is, when that is one of the caller's own agents and not the one asked for (ADEV-1378). */
  agent?: QueueAgentIdentity
  id: string
  identifier: string | null
  title: string
  description: string | null
  priority: number | null
  dueDateTime: string | null
  listId: string | null
  listName: string | null
  githubRepositoryId: string | null
  /**
   * False for an unassigned task queued by `includeUnassigned`. The claim
   * assigns it; until then it is anybody's, so a loop should claim before it
   * writes a line.
   */
  assigned: boolean
  url: string
  /**
   * Present only when the caller named spill boards (ADEV-452): the board the task came from and
   * whether it is the caller's home board or spill from a later one.
   */
  board?: { listId: string | null; home: boolean }
  /** Present only on the other half of a handoff: the server's record of who asked (ADEV-557). */
  requestedFrom?: RequestedFrom
}

export { LIST_INSTRUCTIONS_MAX_CHARS, type AgentListInstructions }
export type { AgentInbox, AgentInboxIdea } from '@/lib/inbox-ideas'

/** A task with something said on it that the agent has not answered. */
export interface AgentAttentionTask {
  agent?: QueueAgentIdentity
  /** Present only for a human reply to this agent's explicit handback. */
  resume?: AgentResumeContext
  id: string
  identifier: string | null
  title: string
  /** Where it sits now — `doing`, `waiting`, a custom state, or null. */
  statusRole: string | null
  completed: boolean
  url: string
  lastComment: {
    id: string
    authorId: string | null
    authorName: string | null
    createdAt: string
    /** Enough to recognise the comment; the full text is one get_task_comments away. */
    excerpt: string
  }
}

/** A list-chat message posted since the agent last spoke in that channel. */
export interface AgentAttentionMessage {
  id: string
  channelId: string
  authorId: string | null
  authorName: string | null
  content: string
  createdAt: string
}

/**
 * What has been said TO this agent that it has not answered (AWTD-963).
 *
 * Deliberately not filtered by the queue's own predicates. `queue` is
 * Ready ∩ assigned ∩ due — which is why a comment on a task the agent itself
 * moved to Doing, or on one it finished, reached nobody.
 */
export interface AgentAttention {
  tasks: AgentAttentionTask[]
  messages: AgentAttentionMessage[]
  /** True when more is waiting than one poll reports. */
  truncated: boolean
  /**
   * Halves that were NOT read, and why. An unread channel and a quiet one are
   * different facts, and only one of them means "nothing to do".
   */
  skipped: string[]
}

export interface AgentRunnable {
  version: 1
  hasWork: boolean
  reasons: Array<'ready' | 'attention'>
  incomplete: boolean
}

export interface AgentQueueResult {
  agent: { mailbox: string; email: string; id: string | null; name?: string | null }
  mode: string
  empty: boolean
  queue: AgentQueueTask[]
  /** Instructions of the lists the queued tasks sit on; one entry per list. */
  listInstructions: AgentListInstructions[]
  held: {
    notDueCount: number
    /** Assigned to this agent and visible to the caller, but not Ready. */
    notReadyCount: number
    scheduled: Array<{ id: string; title: string; startsAt: string }>
  }
  truncated: boolean
  /** Unanswered comments and chat replies — the loop's inbox (AWTD-963). */
  attention: AgentAttention
  /**
   * Inbox notes waiting to be clarified (ADEV-227). Present only under
   * `includeUnassigned` on a named board — the same membership bound as
   * unassigned Ready work — so every other caller's JSON is unchanged. Not
   * part of `runnable`: the scheduled preflight bounds ideas with seen-keys,
   * and a hosted wake on them would repeat every tick.
   */
  inbox?: AgentInbox
  /**
   * Why the queue is empty, when it is. Absent whenever there is work: a loop
   * with something to do needs no explanation (AWTD-845).
   */
  hint?: string
  /** Additive verdict for loops that must also act on attention (AWTD-1560). */
  runnable: AgentRunnable
  /**
   * Present ONLY when the named board resolved through an explicit business
   * runtime binding (AWTD-1667) — absent, not null, otherwise, so an unbound
   * queue's JSON is byte-for-byte what it was. Identity only: never the
   * credential or payer reference.
   */
  runtimeBinding?: { id: string; revision: number }
  /** The named board's effective orchestration policy as this agent sees it (ADEV-36); absent without `listId`. */
  orchestrationPolicy?: AgentListPolicyView[]
  /** Project goals and guardrails of the queued tasks (ADEV-179); absent when none are stated. */
  projectGoals?: AgentProjectGoals[]
  /**
   * Present only when the caller named spill boards (ADEV-452): why work from each later board was
   * or was not offered, so an idle device never looks like an empty queue.
   */
  spill?: { boards: SpillVerdict[] }
  /** Present only when the caller asked for standing work (ADEV-638). */
  standing?: StandingVerdict
  /** The caller's own agents of the kind asked for, whose work comes first (ADEV-1378). */
  personalAgents?: QueueAgentIdentity[]
}

/**
 * Thrown for a caller mistake — an absent or unrecognised agent identity — so the
 * route can answer 400 without the queue module knowing what an HTTP status is.
 */
export class UnknownAgentError extends Error {
  readonly hint: string

  constructor(message: string) {
    super(message)
    this.name = 'UnknownAgentError'
    this.hint = `Expected one of: ${pollableMailboxes().join(', ')}`
  }
}

/**
 * Thrown for an option combination the queue refuses — today, asking for
 * unassigned work without naming the board it may come from.
 */
export class BadQueueOptionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BadQueueOptionError'
  }
}

export interface AgentQueueOptions {
  /** The agent identity the harness runs as — a mailbox or a full address. */
  agent: string | null | undefined
  /** Whose visibility scopes the queue: the person driving the harness. */
  userId: string
  /** Optional board scope, for accounts whose boards are worked by different harnesses. */
  listId?: string | null
  /**
   * Must a task carry `statusRole: "ready"` to queue? Defaults to TRUE — the rule
   * every existing loop already runs under.
   *
   * `false` relaxes it by exactly one notch, for people who do not use the board
   * (AWTD-871): a task with NO status queues too. A status that IS set still means
   * what it says, so Waiting, Doing and a project's custom states stay out under
   * either setting. `isQueueableStatusRole` owns that rule and says why.
   */
  requireReady?: boolean
  /**
   * Queue UNASSIGNED Ready tasks too, alongside the ones assigned to this agent?
   * Defaults to FALSE.
   *
   * On a board a person keeps for their own agents, Ready IS the handshake and
   * assigning each task first is a second step that buys nothing — /fixall on
   * Astrid's own boards works this way. On a shared list an unassigned Ready
   * task is somebody's untriaged note, which is why it stays opt-in.
   *
   * Narrower than the assigned half on purpose:
   *   - `listId` is REQUIRED. Without it, "unassigned and visible" includes every
   *     public list on the service.
   *   - the board must be one the caller OWNS or is a MEMBER of — public
   *     visibility alone does not make a stranger's backlog yours to work.
   *   - the task must be `ready`, even under `requireReady: false`. An unassigned
   *     task with no status is an Inbox note, not a hand-off.
   *
   * Doing is never queued either way: it is not Ready, and a task in Doing is
   * one a peer session or a person is already on.
   */
  includeUnassigned?: boolean
  /**
   * Read the board's list chat as well as task comments?
   *
   * FALSE BY DEFAULT, and the route sets it from whether the caller's token
   * already carries `chat:read` (AWTD-963). Requiring the scope outright would
   * 403 the WHOLE queue for every existing token — including the task-comment
   * half, which needs nothing new — and stop the loop dead the moment this
   * shipped. Asking instead means the chat half lights up by itself on the
   * first token minted with the scope, with no second deploy.
   */
  includeChat?: boolean
  /**
   * The authenticated runtime asking: its OAuth client id, or null (AWTD-1669).
   * Read only by the runtime-binding pilot, where a bound board's work is
   * discoverable solely by the binding's enrolled runtime (`runtimeSubjectId`).
   */
  runtimePrincipal?: string | null
  identityOnly?: boolean // who the agent is, no queue read (AWTD-1553)
  /**
   * Later boards, in order, whose Ready work this caller may take when idle (ADEV-452). `listId` is
   * home. Absent or empty: exactly the single-board response.
   */
  spillListIds?: string[]
  /** Offer one approved standing item when every queue is empty (ADEV-638). */
  includeStanding?: boolean
  /** What the caller's machine has (`xcode`, `cargo`, ...); a spilled task's declared needs must fit. */
  capabilities?: string[]
}

/**
 * The status half of the queue's WHERE clause.
 *
 * `isQueueableStatusRole` is the rule; this is the same rule expressed as a query,
 * because the queue filters in the database rather than in memory. The two are kept
 * next to each other on purpose — a Prisma filter that drifts from the predicate is
 * the silent kind of wrong, since a queue that matches too little reads exactly like
 * a quiet day.
 *
 * NULL has to be named explicitly. `{ in: ["ready"] }` does not match NULL in SQL,
 * and NULL is the entire population this flag exists for.
 */
function queuedStatusFilter(requireReady: boolean) {
  if (requireReady) return { statusRole: READY_STATUS_ROLE }
  return { OR: [{ statusRole: READY_STATUS_ROLE }, { statusRole: null }] }
}

/**
 * The complement: assigned to this agent but held OUT by its status. Only asked
 * when the queue came back empty, to say which condition was the unmet one.
 *
 * It has to be the exact negation of `queuedStatusFilter`, or the explanation
 * describes a different rule from the one that produced the emptiness:
 *
 *   - requiring Ready, the holds are every other status AND the unstatused. The
 *     reported failure (AWTD-845) was `statusRole: NULL` on every task, so that
 *     case is named rather than left to how NOT treats NULL — a filter that
 *     quietly skipped the null rows would answer "nothing is assigned" for the
 *     one situation this count exists to explain.
 *   - not requiring Ready, an unstatused task is QUEUED, so counting it as held
 *     would report a hold that is not happening and send the caller to fix a
 *     status that is already fine. What is left is work somebody deliberately
 *     parked: Waiting, Doing, or a project's own state.
 */
function heldByStatusFilter(requireReady: boolean) {
  // Testing is left out (ADEV-852): landed work waits there for a person to move it to Done, which
  // is not a hold to fix. Counting it told the loop "3 tasks are not in Ready" about exactly those.
  if (requireReady) {
    return { OR: [{ statusRole: null }, { statusRole: { notIn: [READY_STATUS_ROLE, TESTING_STATUS_ROLE] } }] }
  }
  return { statusRole: { not: null, notIn: [TESTING_STATUS_ROLE] } }
}

/** May `userId` poll this Custom Agent's queue? Only the agent's own token, or its owner. */
function callerMayPollCustomAgent(
  agentUser: Parameters<typeof personalAgentOwnerId>[0] & { id: string } | null,
  userId: string
): boolean {
  return !!agentUser && isPersonalAgent(agentUser) && (agentUser.id === userId || personalAgentOwnerId(agentUser) === userId)
}

/** The queue for whoever is asking: their own agents of that kind first (ADEV-1378), then the one named. */
export const buildAgentQueue = (options: AgentQueueOptions): Promise<AgentQueueResult> =>
  buildQueueWithPersonalAgents(options, buildQueueOfOne)

/** The queue of ONE agent identity. */
async function buildQueueOfOne({
  agent,
  userId,
  listId = null,
  requireReady = true,
  includeUnassigned = false,
  includeChat = false,
  runtimePrincipal = null,
  identityOnly = false,
  spillListIds = [],
  includeStanding = false,
  capabilities = [],
}: AgentQueueOptions): Promise<AgentQueueResult> {
  // No default identity, ever. A loop that guesses which agent it is claims
  // another harness's work — the one failure here that costs duplicated effort
  // rather than an empty answer.
  const requested = agent?.trim()
  if (!requested) {
    throw new UnknownAgentError('agent is required')
  }

  const email = requested.includes('@') ? requested.toLowerCase() : agentEmail(requested)
  const mailbox = agentMailboxFromEmail(email)

  // A typo has to fail LOUDLY. `claud@` is a perfectly well-shaped agent address
  // that no row will ever match, so accepting it would answer "nothing queued"
  // on every run, forever, with nothing saying why — the exact silent failure a
  // scheduled loop cannot debug.
  // A Custom Agent (`<name>.oc@<domain>`) is not a built-in mailbox, so it is
  // admitted by who the CALLER is, below, not by the pollable list (AWTD-1642).
  const isCustom = isCustomAgentEmail(email)
  if (
    !mailbox ||
    !isBrandAgentEmail(email) ||
    (!isCustom && !pollableMailboxes().includes(mailbox))
  ) {
    throw new UnknownAgentError(`Unknown agent "${requested}"`)
  }

  if (spillListIds.length > 0 && !listId) {
    throw new BadQueueOptionError('spillListIds requires listId, the home board that comes first.')
  }
  if (includeUnassigned && !listId) {
    throw new BadQueueOptionError(
      'includeUnassigned requires listId — unassigned work is taken from one named board, never from every list the caller can see.'
    )
  }

  // Visibility is the CALLER's, not the agent's: the queue may only contain tasks
  // the person driving the harness could already read.
  const visibleToCaller = {
    OR: [...onListWhere(userId).OR, { privacy: 'PUBLIC' as const }],
  }

  // One resolver (AWTD-1667). With ASTRID_RUNTIME_BINDING_RESOLVER off, or on a
  // board with no binding, this is exactly getAgentExecutionMode for the caller
  // and the board is not even looked up. A named board's binding is read only
  // within what the caller can see, so a denial cannot reveal a stranger's
  // board. A binding that cannot be used throws: an empty queue would read as a
  // quiet day, and a personal one would be the fall-back the RFC forbids.
  const board =
    runtimeBindingResolverEnabled() && listId
      ? await prisma.taskList.findFirst({
          where: { id: listId, ...visibleToCaller },
          select: { runtimeBindingId: true },
        })
      : null
  const runtime = await resolveAgentRuntime({
    agentEmail: email,
    legacyUserId: userId,
    board: board && listId ? { id: listId, runtimeBindingId: board.runtimeBindingId } : null,
  })
  // The pilot (AWTD-1669): a named bound board answers only to its runtime, and
  // bound boards are hidden from everyone else (lib/runtime-binding/task-runtime.ts).
  const hiddenBoundBoards = await pilotQueueScope({ runtime, userId, agentEmail: email, runtimePrincipal })
  if (runtime.kind === 'denied') throw new RuntimeBindingDeniedError(runtime)
  const mode = runtime.mode
  // Identity only. The plan's credential and payer references stay server-side.
  const runtimeBinding =
    runtime.kind === 'bound' ? { id: runtime.plan.bindingId, revision: runtime.plan.revision } : undefined

  const agentUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true, name: true, isAIAgent: true, aiAgentType: true, aiAgentConfig: true, agentOwnerId: true, agentKind: true },
  })

  // The auth rule for a custom agent: the caller is that agent, or is the person
  // who registered it. Everything else — unknown row, a human or a built-in bot
  // at a look-alike address, someone else's agent — gets the SAME error as a
  // typo, so the endpoint cannot be used to learn which custom agents exist.
  if (isCustom && !callerMayPollCustomAgent(agentUser, userId)) {
    throw new UnknownAgentError(`Unknown agent "${requested}"`)
  }

  // A polling-only mailbox the caller turned Off gets no work (AWTD-1563). Its
  // harness may still be scheduled, and Off means nothing should pick tasks up.
  // Behind the flag, and only for those mailboxes: everything else is unchanged.
  if (mode === 'off' && agentExecutionModeHonorOffEnabled() && isModeLockedToPolling(mailbox)) {
    const agent = { mailbox, email, id: agentUser?.id ?? null, name: agentUser?.name }
    return emptyAgentQueue(agent, mode, agentOffHint(mailbox), runtimeBinding)
  }

  // An agent identity that does not exist yet is an empty queue, not an error:
  // the row is created the first time someone assigns work to it. `identityOnly` (AWTD-1553): same shape, with the id.
  if (!agentUser?.isAIAgent || identityOnly) {
    // An identity nobody has used yet has nothing to answer either.
    const id = agentUser?.isAIAgent ? agentUser.id : null
    const { hint, ...empty } = emptyAgentQueue({ mailbox, email, id }, mode, nothingAssignedHint(mailbox), runtimeBinding)
    return identityOnly ? empty : { ...empty, hint }
  }


  // One shape, used by the queue and by the count that explains an empty one. A
  // count drawn more widely would report work the caller cannot see.
  const boundScope = hiddenBoundBoards ? { none: hiddenBoundBoards } : {}
  const listScope = { some: listId ? { id: listId, ...visibleToCaller } : visibleToCaller, ...boundScope }

  // Assignment is the handshake, and by default it is REQUIRED — an unassigned
  // Ready task on a shared list is somebody's untriaged note rather than an
  // invitation. Ready is a FIELD on the task (AWTD-562), not membership in a list.
  const assignedToAgent: Prisma.TaskWhereInput = {
    assigneeId: agentUser.id,
    ...queuedStatusFilter(requireReady),
    lists: listScope,
  }

  // `includeUnassigned` widens it (see AgentQueueOptions), routed by orchestration policy (ADEV-36).
  // A custom agent's `mailbox` is the shared `openclaw`; a rule may name it by its own (ADEV-1378).
  const policy = listId ? await listPolicyForAgent(listId, isCustom ? email.split('@')[0] : mailbox, userId) : null
  const unassignedOnOwnBoard: Prisma.TaskWhereInput | null =
    includeUnassigned && listId && (policy?.route.take ?? true)
      ? {
          assigneeId: null,
          statusRole: READY_STATUS_ROLE,
          lists: {
            some: {
              id: listId,
              ...onListWhere(userId),
            },
            ...boundScope,
          },
        }
      : null

  const queueWhere: Prisma.TaskWhereInput = {
    completed: false,
    ...(unassignedOnOwnBoard
      ? { OR: [assignedToAgent, unassignedOnOwnBoard] }
      : assignedToAgent),
  }
  const selected = await selectAgentQueueTasks(queueWhere)
  const { scheduled, notDueCount, truncated } = selected
  // ADEV-726: a caller that names its capabilities is never handed work it cannot do, home board included.
  const dueTasks = await withinCapabilities(selected.dueTasks, capabilities)
  const empty = dueTasks.length === 0

  // Asked only when the answer is empty. A loop with work to do must not pay a
  // second query to explain an emptiness it does not have (AWTD-845).
  const notReadyCount = empty
    ? await prisma.task.count({
        where: {
          assigneeId: agentUser.id,
          completed: false,
          ...heldByStatusFilter(requireReady),
          lists: listScope,
        },
      })
    : 0

  const attention = await buildAttention({
    agentId: agentUser.id,
    // A personal agent signs its handbacks with its kind, the name its loop runs under.
    mailbox: isCustom && agentUser.agentKind && agentUser.agentKind !== 'custom' ? agentUser.agentKind : mailbox,
    listScope,
    listId,
    includeChat,
  })
  const reasons: AgentRunnable['reasons'] = []
  if (dueTasks.length > 0) reasons.push('ready')
  if (attention.tasks.length > 0 || attention.messages.length > 0) reasons.push('attention')

  // Spill (ADEV-452): only an idle device takes another board's work. Home work and the home
  // attention inbox always come first, so a device with something to do is never handed more.
  const spill =
    listId && spillListIds.length > 0
      ? reasons.length === 0
        ? await resolveSpill({ agentId: agentUser.id, userId, homeListId: listId, spillListIds, capabilities, boundScope })
        : { tasks: [], boards: homeHasWorkVerdicts(spillListIds, listId) }
      : null
  const spilled = spill?.tasks ?? []
  if (spilled.length > 0) reasons.push('ready')

  // Standing work (ADEV-638): only when home, spill and attention are all empty.
  const standing =
    includeStanding && listId && reasons.length === 0
      ? await resolveStanding({ agentId: agentUser.id, userId, boundScope })
      : null
  if (standing?.task) reasons.push('ready')
  const standingTasks = standing?.task ? [{ task: standing.task, boardListId: standing.verdict.listId as string }] : []

  const offered = [...spilled, ...standingTasks]
  const answered = offered.length > 0 ? offered.map(entry => entry.task) : dueTasks
  // A task also on a list the caller cannot open is offered without that list's name or instructions (ADEV-1623).
  const lists = await listsShownToEach(answered.map(task => ({ readerId: userId, lists: task.lists })))
  const queued = answered.map((task, index) => ({ ...task, lists: lists[index] }))
  const boardOf = new Map(offered.map(entry => [entry.task.id, entry.boardListId]))

  const projectGoals = await collectProjectGoals(queued)
  const requestedFrom = await loadRequestedFrom(queued.map(task => task.id), userId)

  // Ideas follow unassigned Ready work's bound exactly: a board the caller is on, routed to this agent.
  const inbox = unassignedOnOwnBoard && listId
    ? await buildInboxIdeas({ agentId: agentUser.id, userId, listId, boundScope })
    : null

  return {
    agent: { mailbox, email, id: agentUser.id, name: agentUser.name },
    mode,
    // An explicit flag, so a loop can stop without interpreting an array.
    empty: queued.length === 0,
    hint: queued.length === 0
      ? emptyQueueHint(mailbox, notReadyCount, scheduled, requireReady, includeUnassigned)
      : undefined,
    queue: queued.map(task => ({
      id: task.id,
      identifier: task.identifier,
      title: task.title,
      description: task.description,
      priority: task.priority,
      dueDateTime: task.dueDateTime?.toISOString() ?? null,
      listId: task.lists[0]?.id ?? null,
      listName: task.lists[0]?.name ?? null,
      githubRepositoryId: task.lists.find(l => l.githubRepositoryId)?.githubRepositoryId ?? null,
      assigned: task.assigneeId !== null,
      url: getTaskUrl(task.id),
      ...(spill || standing ? { board: { listId: boardOf.get(task.id) ?? listId, home: !boardOf.has(task.id) } } : {}),
      ...(requestedFrom.has(task.id) ? { requestedFrom: requestedFrom.get(task.id) } : {}),
    })),
    // A queue waiting on the clock must not look like an idle one — say WHEN, so
    // a recurring task that is simply not due yet is visibly different from one
    // nobody has queued.
    held: {
      notDueCount,
      notReadyCount,
      scheduled,
    },
    listInstructions: collectListInstructions(queued),
    // A truncated page would hide queued work behind a backlog and report a clean
    // run, so say it rather than working a silent subset.
    truncated,
    attention,
    ...(inbox ? { inbox } : {}),
    runnable: {
      version: 1,
      hasWork: reasons.length > 0,
      reasons,
      incomplete: truncated || attention.truncated || attention.skipped.length > 0,
    },
    ...(policy ? { orchestrationPolicy: [policy] } : {}),
    ...(runtimeBinding ? { runtimeBinding } : {}),
    ...(projectGoals.length ? { projectGoals } : {}),
    ...(spill ? { spill: { boards: spill.boards } } : {}),
    ...(standing ? { standing: standing.verdict } : {}),
  }
}

/**
 * The inbox: what has been said to this agent that it has not answered.
 *
 * Two reads, neither of which reuses the queue's filters — those filters ARE
 * the deafness. A comment on a task the agent moved to Doing, and a comment on
 * one it completed, are precisely the cases `queue` holds out and precisely the
 * cases somebody is waiting on an answer for.
 */
async function buildAttention({
  agentId,
  mailbox,
  listScope,
  listId,
  includeChat,
}: {
  agentId: string
  mailbox: string
  listScope: object
  listId: string | null
  includeChat: boolean
}): Promise<AgentAttention> {
  const skipped: string[] = []

  // Every task assigned to this agent that anyone has ever commented on —
  // ANY status, completed included. Bounded, and the bound is reported.
  const candidates = await prisma.task.findMany({
    where: {
      assigneeId: agentId,
      lists: listScope,
      // Without this, the page fills with tasks nobody has said anything on and
      // the ones that need an answer fall off the end of it.
      comments: { some: { authorId: { not: null } } },
    },
    select: {
      id: true,
      identifier: true,
      title: true,
      statusRole: true,
      completed: true,
      completedAt: true,
      comments: {
        // SYSTEM EVENTS ARE EXCLUDED HERE, not filtered afterwards. "Jon Paris
        // marked this as complete" carries authorId null; if it could be "the
        // newest comment", completing or reassigning a task after a question
        // would bury that question permanently.
        where: { authorId: { not: null } },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: {
          id: true,
          content: true,
          createdAt: true,
          updatedAt: true,
          authorId: true,
          author: { select: { id: true, name: true, isAIAgent: true } },
        },
      },
    },
    // Most recently touched first, so a truncated inbox drops the stalest.
    orderBy: { updatedAt: 'desc' },
    take: ATTENTION_LIMIT,
  })

  const tasks: AgentAttentionTask[] = candidates
    // `?.[0]` because the relation is optional in the row type even though the
    // select always asks for it — an absent comment list is nothing to answer.
    //
    // `completedAt` is what stops the loop's own completion reports reading as
    // unanswered questions (AWTD-969). It is a MEMORY filter rather than part
    // of the WHERE because Prisma cannot compare a related row's createdAt to
    // the parent's completedAt — so `truncated` below counts candidates, not
    // results. AWTD-970 removes the noise at source.
    .filter(task => awaitsAgentReply({
      comment: task.comments?.[0],
      completedAt: task.completedAt,
      // Another agent's recorded question on a task this agent holds is its to answer (AWTD-1695).
      readerId: agentId,
    }))
    .map(task => {
      const last = task.comments[0]
      return {
        id: task.id,
        identifier: task.identifier,
        title: task.title,
        statusRole: task.statusRole,
        completed: task.completed,
        url: getTaskUrl(task.id),
        lastComment: {
          id: last.id,
          authorId: last.authorId,
          authorName: last.author?.name ?? null,
          createdAt: last.createdAt.toISOString(),
          excerpt: excerpt(last.content),
        },
      }
    })

  const messages = await unansweredChatMessages({ agentId, mailbox, listId, includeChat, skipped })

  // A handback sits in the Inbox (no status), assigned to the human, until an
  // atomic resume claim (R4: waiting on a person is not Waiting).
  // Only a named board is read; public visibility alone does not widen this inbox.
  const handbacks = listId ? await prisma.task.findMany({
    where: {
      completed: false,
      statusRole: null,
      assignee: { isAIAgent: false },
      lists: listScope,
      comments: { some: { authorId: agentId, content: { contains: `AGENT-HANDBACK: ${mailbox}` } } },
    },
    select: {
      id: true, identifier: true, title: true, statusRole: true, completed: true,
      assigneeId: true, assignee: { select: { isAIAgent: true } },
      lists: { select: { id: true } },
      comments: {
        orderBy: { createdAt: 'desc' }, take: 100,
        select: { id: true, authorId: true, content: true, createdAt: true, updatedAt: true,
          author: { select: { name: true, isAIAgent: true } } },
      },
    },
    orderBy: { updatedAt: 'desc' }, take: ATTENTION_LIMIT,
  }) : []
  for (const task of handbacks) {
    const resume = pendingAgentHandback({ task, agentId, mailbox, listId: listId! })
    if (!resume) continue
    const last = task.comments.find(comment => comment.id === resume.replyCommentId)!
    tasks.push({
      id: task.id, identifier: task.identifier, title: task.title,
      statusRole: task.statusRole, completed: task.completed, url: getTaskUrl(task.id), resume,
      lastComment: { id: last.id, authorId: last.authorId, authorName: last.author?.name ?? null,
        createdAt: last.createdAt.toISOString(), excerpt: excerpt(last.content) },
    })
  }

  // Another agent answered this agent's recorded question (AWTD-1695):
  // the agent wake's `agent-answer`, so the run it starts finds what it was woken for.
  const asked = listId ? await prisma.task.findMany({
    where: {
      lists: listScope,
      comments: { some: { authorId: agentId, content: { contains: `AGENT-HANDBACK: ${mailbox}` } } },
    },
    select: {
      id: true, identifier: true, title: true, statusRole: true, completed: true,
      comments: {
        where: { authorId: { not: null } }, orderBy: { createdAt: 'desc' }, take: 20,
        select: { id: true, authorId: true, content: true, createdAt: true, updatedAt: true,
          author: { select: { name: true, isAIAgent: true } } },
      },
    },
    orderBy: { updatedAt: 'desc' }, take: ATTENTION_LIMIT,
  }) : []
  for (const task of asked) {
    const answer = pendingAgentAnswer({ comments: task.comments ?? [], agentId, mailbox })
    if (!answer || tasks.some(listed => listed.id === task.id)) continue
    const last = task.comments.find(comment => comment.id === answer.answerCommentId)!
    tasks.push({
      id: task.id, identifier: task.identifier, title: task.title,
      statusRole: task.statusRole, completed: task.completed, url: getTaskUrl(task.id),
      lastComment: { id: last.id, authorId: last.authorId, authorName: last.author?.name ?? null,
        createdAt: last.createdAt.toISOString(), excerpt: excerpt(last.content) },
    })
  }

  return {
    tasks,
    messages,
    // `>=`, not `===`: the page is what came back, and a row count at or over
    // the limit means there is more behind it either way.
    truncated: candidates.length >= ATTENTION_LIMIT || handbacks.length >= ATTENTION_LIMIT || asked.length >= ATTENTION_LIMIT,
    skipped,
  }
}

