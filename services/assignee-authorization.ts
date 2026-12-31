/**
 * Who may be put on a task as its assignee.
 *
 * Extracted from services/task.service.ts rather than added to it (AWTD-887):
 * the file is budgeted by tests/rules/oversized-files-ratchet.test.ts, and this
 * rule is a self-contained decision with its own tests
 * (tests/services/assignee-authorization.test.ts).
 */

import { prisma } from '@/lib/prisma'
import { assigneeCanBeAssigned } from '@/lib/task-assignee'
import { canUserAssignAgentToTask, PROJECT_ACCESS_INCLUDE } from '@/lib/list-permissions'
import { taskBackendFor, GITHUB_PROJECT_BACKEND } from '@/lib/backends/resolve'
import { assigneeIdsOf, nextAssigneeIds } from '@/lib/task-assignees'
import { findNotConnectedAgentAssignees } from '@/lib/ai/assignable-agents'
import type { AgentDecision } from '@/lib/assignable-users'
import { AgentConnectionUnknownError } from '@/lib/ai/agent-connection-unknown'
import {
  PERSONAL_AGENT_SELECT,
  isPersonalAgent,
  refuseAgentWork,
  type AgentRefusal,
} from '@/lib/custom-agents/personal-agent'

export const AGENT_NOT_CONNECTED = 'AGENT_NOT_CONNECTED'

/** The check itself failed (ADEV-1478): temporary, and no reason to reconnect the agent. */
export const AGENT_CONNECTION_UNKNOWN = 'AGENT_CONNECTION_UNKNOWN'

export type NotConnectedRefusal =
  | { ok: false; status: 422; error: string; code: typeof AGENT_NOT_CONNECTED }
  | { ok: false; status: 503; error: string; code: typeof AGENT_CONNECTION_UNKNOWN }

/**
 * An agent with no connection cannot be given tasks (ADEV-414, ADEV-422). One
 * message for every write path: update, create, copy and handoff.
 */
export function notConnectedMessage(agent: { name: string | null; email: string; reason?: AgentDecision['reason'] }): string {
  // The code is the one clients already read for an agent that cannot work; the words say why (ADEV-1476).
  if (agent.reason === 'off') {
    return `${agent.name || agent.email} is turned off, so it cannot be given tasks. Turn it on in Settings first.`
  }
  return `${agent.name || agent.email} is not connected, so it cannot be given tasks. Connect it in Settings first.`
}

async function refuseNotConnected(userId: string, assigneeIds: readonly string[]): Promise<NotConnectedRefusal | null> {
  try {
    const [agent] = await findNotConnectedAgentAssignees(userId, assigneeIds)
    return agent ? { ok: false, status: 422, error: notConnectedMessage(agent), code: AGENT_NOT_CONNECTED } : null
  } catch (error) {
    if (!(error instanceof AgentConnectionUnknownError)) throw error
    return { ok: false, status: 503, error: error.message, code: AGENT_CONNECTION_UNKNOWN }
  }
}

export type AssigneeAuthorization =
  /**
   * `assigneeExists` reports what the lookup below already had to learn:
   * whether a user row exists for this id. Create needs that answer too, to
   * turn a bad id into a 400 rather than the foreign-key 500 Prisma would
   * raise, and asking for it twice would put a second round-trip on the create
   * path for nothing (AWTD-891).
   */
  | { ok: true; assigneeExists: boolean }
  | { ok: false; status: 400 | 403; error: string }
  | AgentRefusal

/**
 * May this actor put this assignee on this task?
 *
 * A PERSONAL AGENT HAS ITS OWN RULE (ADEV-1378). It runs on its owner's computer and plan, so its
 * owner decides, list by list, and neither the task's creator nor a list admin gets an exception:
 * astrid-core's `mayGiveWork`, asked through lib/custom-agents/personal-agent.ts. The two rules
 * below are for people and for the shared built-in agents.
 *
 * TWO RULES, AND ONLY ONE OF THEM APPLIES TO A GIVEN ASSIGNEE (AWTD-887).
 *
 * `assigneeCanBeAssigned` is about **people**: handing someone an arbitrary
 * task grants them access to it and sends them notifications, so an assignee
 * has to hold a role on one of the task's lists. That rule says nothing useful
 * about an agent — an agent identity cannot be spammed — and applying it to one
 * was the bug: it refused every agent that held no role on the task's lists,
 * and it refused ALL of them on a task with no lists, because
 * `assigneeCanBeAssigned(id, [])` is false by definition. The assignee picker
 * offers agents on exactly that basis (`getOfferableAgentEmails` is "what can
 * WORK", task 9dbe0b17), so the picker promised what the write path refused and
 * the assignment silently rolled back to its previous value.
 *
 * `canUserAssignAgentToTask` is the rule for agents (task 0672b69b) and it is
 * the stricter one, because pointing an agent at a task spends the list's
 * configured user's API key and may execute code on their machine.
 *
 * Both task WRITES reach this — `updateTaskWithSideEffects` and, since
 * AWTD-891, `createTaskWithSideEffects`. Create had its own inline copy of the
 * people-rule and no agent rule at all, which made creating a task the easy
 * version of the exposure 0672b69b closed: no existing task to rewrite, just a
 * POST naming a list you may add to and an `assigneeId` naming an agent. On
 * create the actor IS the creator, so the agent branch collapses to *"you hold
 * a role on every list you are putting this on"* — which is exactly what the
 * collaborative-public bypass in the create path skips.
 *
 * It now runs for EVERY agent assignment, where it previously ran only when the
 * actor was not the task's creator. That is deliberate and is what makes
 * dropping the people-rule safe: without it, creating a task on a collaborative
 * public list you hold no role on and pointing your own agent at it would bill
 * that list's configured user — the exposure 0672b69b closed, reopened from the
 * other side.
 */
export async function authorizeAssigneeChange(args: {
  assigneeId: string
  actorId: string
  task: { id: string; creatorId: string | null }
  targetListIds: string[]
  /** v1's rule. Legacy's assign-by-email path creates placeholder users who are members of nothing. */
  requireListMembership: boolean
  /** The task is already theirs, and a client sent the whole task back. Only a personal agent's rule reads it. */
  alreadyAssigned?: boolean
}): Promise<AssigneeAuthorization> {
  const { assigneeId, actorId, task, targetListIds, requireListMembership, alreadyAssigned } = args

  const assignee = await prisma.user.findUnique({
    where: { id: assigneeId },
    select: PERSONAL_AGENT_SELECT,
  })

  const assigneeExists = !!assignee

  if (isPersonalAgent(assignee)) {
    const refused = alreadyAssigned ? null : await refuseAgentWork(assignee!, actorId, targetListIds)
    return refused ?? { ok: true, assigneeExists }
  }

  // A person — or an id that matches no user at all, which must fall to the
  // people-rule's 400 rather than being waved through the agent path.
  if (!assignee?.isAIAgent) {
    if (!requireListMembership) return { ok: true, assigneeExists }
    // lib/task-assignee.ts already answers exactly this, as a COUNT rather than
    // a fetch-and-filter. Re-deriving it here would be a third copy of the rule
    // that exists to stop unsolicited task planting.
    if (!(await assigneeCanBeAssigned(assigneeId, targetListIds))) {
      return { ok: false, status: 400, error: 'Assignee must be a member of one of the task lists' }
    }
    return { ok: true, assigneeExists }
  }

  const refusal = {
    ok: false as const,
    status: 403 as const,
    error: 'Only the task creator, or a list owner or admin, can assign an AI agent to this task',
  }

  // No list to consent for the task, and nobody but its creator can see it.
  if (targetListIds.length === 0) {
    return canUserAssignAgentToTask({ id: actorId }, task, null)
      ? { ok: true, assigneeExists }
      : refusal
  }

  const lists = await prisma.taskList.findMany({
    where: { id: { in: targetListIds } },
    select: {
      id: true,
      ownerId: true,
      privacy: true,
      publicListType: true,
      listType: true,
      projectId: true,
      aiAgentsEnabled: true,
      listMembers: { select: { userId: true, role: true } },
      ...PROJECT_ACCESS_INCLUDE,
    },
  })

  // EVERY list has to allow it: a task on the actor's own list AND a victim's
  // shared list would otherwise be assignable on the strength of the one the
  // actor owns, while the run bills the other.
  const allowed = lists.every(list => canUserAssignAgentToTask({ id: actorId }, task, list as never))
  return allowed ? { ok: true, assigneeExists } : refusal
}

/**
 * The UPDATE path's whole assignee gate, for one assignee or several (AWTD-1190).
 *
 * Works out who the write leaves assigned (lib/task-assignees.ts), then puts
 * the assignee the caller named and everyone newly added through
 * `authorizeAssigneeChange` — the same decision each, never a second one.
 */
export async function authorizeAssigneeWrite(args: {
  intent: { assigneeId?: string | null; assigneeIds?: unknown }
  actorId: string
  /**
   * Whose connections decide whether an agent is connected: the signed-in person, when an agent
   * signs for them (ADEV-1478). The agent's own account has none, so asking it refused them all.
   */
  connectionUserId?: string
  task: { id: string; creatorId: string | null; assigneeId?: string | null; assigneeIds?: readonly string[] | null }
  targetListIds: string[]
  requireListMembership: boolean
}): Promise<{ ok: true; assigneeIds: string[] } | { ok: false; status: 400 | 403; error: string } | AgentRefusal | NotConnectedRefusal> {
  const { intent, actorId, connectionUserId = actorId, task, targetListIds, requireListMembership } = args
  const already = new Set(assigneeIdsOf(task))

  // Several assignees only where the backend has them: a GitHub board.
  // `assigneeId` alone replaces the first entry and keeps the rest (§9.5).
  const multiple = (await taskBackendFor(targetListIds)).kind === GITHUB_PROJECT_BACKEND
  const next = nextAssigneeIds({ current: assigneeIdsOf(task), intent, multiple })
  if (!next.ok) return { ok: false, status: 400, error: next.error }

  // Self-assignment needs no permission: the actor is already the one who can
  // see the task, and nobody is being handed anything they did not ask for.
  const named = new Set([...(intent.assigneeId ? [intent.assigneeId] : []), ...next.added])
  const toAuthorize = new Set([...named].filter(id => id !== actorId))
  for (const assigneeId of toAuthorize) {
    const authorized = await authorizeAssigneeChange({
      assigneeId,
      actorId,
      task: { id: task.id, creatorId: task.creatorId },
      targetListIds,
      requireListMembership,
      alreadyAssigned: already.has(assigneeId),
    })
    if (!authorized.ok) return authorized
  }

  // Agents the task already has are left alone, so a revoked connection never blocks other edits.
  const notConnected = await refuseNotConnected(connectionUserId, [...named].filter(id => id !== connectionUserId && !already.has(id)))
  if (notConnected) return notConnected

  // An agent run is keyed on `assigneeId`, so an agent further down the list
  // would be assigned and never run.
  const others = next.assigneeIds.slice(1)
  if (others.length > 0 && (await prisma.user.count({ where: { id: { in: others }, isAIAgent: true } })) > 0) {
    return { ok: false, status: 400, error: 'agent_must_be_first_assignee' }
  }

  return { ok: true, assigneeIds: next.assigneeIds }
}

/**
 * The CREATE path's whole assignee gate (AWTD-891).
 *
 * Lives here rather than in `createTaskWithSideEffects` for the same reason
 * `authorizeAssigneeChange` does: it is a self-contained decision about who may
 * be put on a task, and task.service.ts is budgeted by
 * tests/rules/oversized-files-ratchet.test.ts.
 *
 * Create asks a slightly different question than update, in two ways:
 *
 * - **The task does not exist yet, so the actor IS its creator.** That is not
 *   a loophole. The agent rule's creator branch still requires a role on every
 *   target list, which is precisely the control that the create path's
 *   collaborative-public bypass skips: anyone may add a task to such a list,
 *   and before this they could point it at an agent and bill the list's
 *   configured user.
 *
 * - **Only an assignee the CALLER asked for is authorised.** `resolveAssignee`
 *   may also settle on the list's own `defaultAssigneeId`, and that is a
 *   deliberate exemption rather than an oversight: a default is configured by
 *   the list OWNER, so an agent sitting there is that owner's own consent to
 *   spend their own key — the very person the rule protects. Authorising it
 *   against the actor would instead break the lists that exist for other people
 *   to file into.
 *
 * Self-assignment needs no permission either way: the actor can already see the
 * task, and nobody is being handed anything they did not ask for.
 */
export async function authorizeNewTaskAssignee(args: {
  /** What the caller asked for. A list's own default is NOT this. */
  requested: string | null | undefined
  /** What `resolveAssignee` settled on, with defaults and public-list stripping applied. */
  resolved: string | null
  actorId: string
  targetListIds: string[]
  requireListMembership: boolean
}): Promise<{ ok: true } | { ok: false; status: 400 | 403; error: string } | AgentRefusal | NotConnectedRefusal> {
  const { requested, resolved, actorId, targetListIds, requireListMembership } = args

  if (!resolved || resolved === actorId) return { ok: true }

  let assigneeExists = false
  if (requested && requested === resolved) {
    const authorized = await authorizeAssigneeChange({
      assigneeId: requested,
      actorId,
      task: { id: '', creatorId: actorId },
      targetListIds,
      requireListMembership,
    })
    if (!authorized.ok) return authorized
    assigneeExists = authorized.assigneeExists
    const notConnected = await refuseNotConnected(actorId, [requested])
    if (notConnected) return notConnected
  }

  // A bad assignee id is the caller's mistake, so it gets a 400 rather than the
  // foreign-key 500 Prisma would raise. Skipped when the authorisation above
  // already looked the user up — otherwise this would put a second round-trip
  // on the hottest create path there is.
  if (!assigneeExists) {
    const assignee = await prisma.user.findUnique({
      where: { id: resolved },
      select: { id: true },
    })
    if (!assignee) {
      return { ok: false, status: 400, error: `Invalid assignee ID: ${resolved}` }
    }
  }

  return { ok: true }
}

/**
 * A list's default is a personal agent, and this person may not give it work (ADEV-1378). The task
 * is theirs to create, so it is created with nobody on it rather than refused: the default was set
 * for the people the agent does take work from.
 *
 * A person who has left the list since they were made its default gets nothing either: a task opens
 * for its assignee, so they would go on reading new ones (ADEV-1584).
 */
export async function defaultAssigneeFor(resolved: string | null, args: {
  requested: string | null | undefined
  actorId: string
  targetListIds: string[]
}): Promise<string | null> {
  const { requested, actorId, targetListIds } = args
  if (!resolved || requested !== undefined || resolved === actorId) return resolved
  const user = await prisma.user.findUnique({ where: { id: resolved }, select: PERSONAL_AGENT_SELECT })
  // No such user is a bad id, which `authorizeNewTaskAssignee` answers.
  if (!user) return resolved
  if (isPersonalAgent(user)) return (await refuseAgentWork(user, actorId, targetListIds)) ? null : resolved
  return user.isAIAgent || (await assigneeCanBeAssigned(resolved, targetListIds)) ? resolved : null
}

/**
 * Who a new task is given to: {@link resolveAssignee}'s answer, less a default the actor may not use.
 */
export async function settleNewTaskAssignee(args: Parameters<typeof resolveAssignee>[0]): Promise<string | null> {
  const { requested, actorId, connectListIds } = args
  return defaultAssigneeFor(resolveAssignee(args), { requested, actorId, targetListIds: connectListIds })
}

/**
 * Which user, if anyone, a NEW task belongs to.
 *
 * The other half of `authorizeNewTaskAssignee`, which takes this function's
 * answer as its `resolved` argument and has named it in its own doc comment
 * since AWTD-891. It lived in services/task.service.ts until AWTD-1002, where
 * the oversized-file budget refused that file's next feature: "who gets
 * assigned by default" and "who may be assigned at all" are one question asked
 * twice, and keeping them apart meant the create path read its assignee rule
 * from two modules.
 *
 * The list default is the subtle part, and its three-way encoding is load-
 * bearing: `undefined` (never configured) leaves the task unassigned, `null`
 * means "whoever created it", and the string `'unassigned'` is an explicit
 * choice that must not be read as a user id.
 */
export function resolveAssignee(args: {
  requested: string | null | undefined
  actorId: string
  lists: Array<Record<string, any>>
  connectListIds: string[]
  hasCopyOnlyPublicList: boolean
}): string | null {
  const { requested, actorId, lists, connectListIds, hasCopyOnlyPublicList } = args

  // A copy-only public list is a template anyone can read and copy. An
  // assignee on one publishes a real person's identity on a public artifact
  // and means nothing to whoever copies it. Collaborative public lists keep
  // their assignees — only members can add tasks there.
  if (hasCopyOnlyPublicList) return null

  if (requested !== undefined) return requested

  if (connectListIds.length === 0) return null

  const firstList = lists.find(list => list.id === connectListIds[0])
  const listDefault = firstList?.defaultAssigneeId
  if (listDefault === undefined) return null
  if (listDefault === null) return actorId
  if (listDefault === 'unassigned') return null
  return listDefault
}
