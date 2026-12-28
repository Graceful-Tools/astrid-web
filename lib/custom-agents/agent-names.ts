/**
 * What to call a personal agent where it is drawn (ADEV-1414).
 *
 * `User.name` is made without knowing who else is on a list, so the agents of Jon Paris and Jon Smith
 * are both stored as "Jon's Claude". Every client draws the `name` it is sent, so the name is settled
 * here, as an answer or a live event is put together, from core's `personalAgentName` and the people
 * on the lists the task or list is seen through.
 *
 * A name its owner chose stays. So does the stored name where the agent and its owner are both off
 * the lists: people there learn no more about that owner. The words are in the owner's language, as
 * the stored name's are. Costs no query unless a personal agent is among the users, and a name that
 * cannot be worked out never fails the read: the stored one goes out.
 */
import { isCustomAgentEmail } from '@/lib/brand/agent-emails'
import {
  PERSONAL_AGENT_SELECT,
  agentPhrase,
  isPersonalAgent,
  peopleOn,
  personalAgentName,
  personalAgentOwnerId,
} from '@/lib/custom-agents/personal-agent'
import { createLogger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'

const log = createLogger('custom-agents.agent-names')

interface NamedUser { id?: string; name?: string | null; email?: string | null }
type MaybeUser = NamedUser | null | undefined
interface Place { listIds: readonly string[]; users: readonly MaybeUser[] }
type Rename = <U>(user: U, listIds: readonly string[]) => U

const PEOPLE_SELECT = {
  id: true,
  isVirtual: true,
  ownerId: true,
  owner: { select: { id: true, name: true, email: true } },
  listMembers: { select: { userId: true, user: { select: { id: true, name: true, email: true, isAIAgent: true } } } },
} as const

const keyOf = (agentId: string, listIds: readonly string[]) => [agentId, ...[...listIds].sort()].join(' ')

/** The names that differ from the stored ones, by agent and the lists it is seen through. */
async function namesFor(places: Array<{ agentId: string; listIds: readonly string[] }>): Promise<Map<string, string>> {
  const [agents, lists] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: [...new Set(places.map(place => place.agentId))] } },
      select: { ...PERSONAL_AGENT_SELECT, agentOwner: { select: { id: true, name: true, email: true, locale: true } } },
    }),
    prisma.taskList.findMany({
      where: { id: { in: [...new Set(places.flatMap(place => place.listIds))] } },
      select: PEOPLE_SELECT,
    }),
  ])
  const agentById = new Map(agents.filter(isPersonalAgent).map(agent => [agent.id, agent]))
  const listById = new Map(lists.filter(list => !list.isVirtual).map(list => [list.id, list]))

  const names = new Map<string, string>()
  for (const { agentId, listIds } of places) {
    const key = keyOf(agentId, listIds)
    const agent = agentById.get(agentId)
    if (!agent || names.has(key)) continue
    const on = listIds.flatMap(id => listById.get(id) ?? [])
    const people = [...new Map(on.flatMap(peopleOn).map(person => [person.id, person])).values()]
    const ownerId = personalAgentOwnerId(agent)
    const known = people.some(person => person.id === ownerId)
      || on.some(list => list.listMembers.some(member => member.userId === agentId))
    if (!known) continue
    const name = personalAgentName(agent, people)
    const text = name.chosen ? null : await agentPhrase(name, agent.agentOwner?.locale)
    if (text) names.set(key, text)
  }
  return names
}

async function renamer(places: Place[]): Promise<Rename> {
  const wanted = places.flatMap(({ listIds, users }) =>
    listIds.length === 0 ? [] : users.flatMap(user => (user?.id && isCustomAgentEmail(user.email) ? [{ agentId: user.id, listIds }] : [])))
  if (wanted.length === 0) return user => user
  try {
    const names = await namesFor(wanted)
    return (user, listIds) => {
      const id = (user as MaybeUser)?.id
      const name = id && names.get(keyOf(id, listIds))
      return name ? { ...user, name } : user
    }
  } catch (err) {
    log.error({ err }, 'Failed to name personal agents; sending their stored names')
    return user => user
  }
}

const idsOf = (lists: unknown) => ((lists ?? []) as Array<{ id: string }>).map(list => list.id)

/** These users as people on `listIds` know them. */
export async function nameAgents<U extends NamedUser>(users: U[], listIds: readonly string[]): Promise<U[]> {
  const rename = await renamer([{ listIds, users }])
  return users.map(user => rename(user, listIds))
}

/** Comments on a task that is on `listIds`, each author named. */
export async function nameCommentAgents<C extends object>(comments: C[], listIds: readonly string[]): Promise<C[]> {
  const authorOf = (comment: C) => (comment as { author?: MaybeUser }).author
  const rename = await renamer([{ listIds, users: comments.map(authorOf) }])
  return comments.map(comment => {
    const author = authorOf(comment)
    const named = rename(author, listIds)
    return named === author ? comment : { ...comment, author: named }
  })
}

/** Tasks carrying their `lists`: the assignee, the creator and each comment's author, where present. */
export async function nameTaskAgents<T extends object>(tasks: T[]): Promise<T[]> {
  type Fields = { lists?: unknown; assignee?: MaybeUser; creator?: MaybeUser; comments?: Array<{ author?: MaybeUser }> | null }
  const rename = await renamer(tasks.map(task => {
    const { lists, assignee, creator, comments } = task as Fields
    return { listIds: idsOf(lists), users: [assignee, creator, ...(comments ?? []).map(comment => comment.author)] }
  }))
  return tasks.map(task => {
    const { lists, assignee, creator, comments } = task as Fields
    const listIds = idsOf(lists)
    return {
      ...task,
      ...(assignee ? { assignee: rename(assignee, listIds) } : {}),
      ...(creator ? { creator: rename(creator, listIds) } : {}),
      ...(comments ? { comments: comments.map(comment => (comment.author ? { ...comment, author: rename(comment.author, listIds) } : comment)) } : {}),
    }
  })
}

/** Lists: each member and the default assignee, where present. */
export async function nameListAgents<L extends { id: string }>(lists: L[]): Promise<L[]> {
  type Fields = { listMembers?: Array<{ user?: MaybeUser }> | null; defaultAssignee?: MaybeUser }
  const rename = await renamer(lists.map(list => {
    const { listMembers, defaultAssignee } = list as Fields
    return { listIds: [list.id], users: [defaultAssignee, ...(listMembers ?? []).map(member => member.user)] }
  }))
  return lists.map(list => {
    const { listMembers, defaultAssignee } = list as Fields
    return {
      ...list,
      ...(defaultAssignee ? { defaultAssignee: rename(defaultAssignee, [list.id]) } : {}),
      ...(listMembers ? { listMembers: listMembers.map(member => (member.user ? { ...member, user: rename(member.user, [list.id]) } : member)) } : {}),
    }
  })
}
