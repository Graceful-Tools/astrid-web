/**
 * Whose email address a reader is shown (ADEV-1598, rule R9 of docs/specs/PROJECT_MEMBERSHIP.md).
 *
 * Somebody on one list of a project sees the names and photos of the project's people, not their
 * addresses. On a project's list, a reader who is not in the project is shown the address of the
 * people with a seat of their own on a list they share, and nobody else's: not a project person's,
 * and not that of somebody who has since left. This is astrid-core's `shows_email` for the roster,
 * asked of everything else that carries a person. Lists outside a project are as they always were.
 *
 * Callers hand over the whole payload. Each person in it is judged by the list, task or channel the
 * payload puts them in, so a response with many tasks needs one call. A hidden address is left out
 * (no `email` key), as in the roster; every client reads the field as optional.
 *
 * The same two calls leave out the lists of a task that its reader cannot open (ADEV-1623,
 * lib/hidden-task-lists.ts), so a route that sends tasks has one thing to remember, not two.
 */
import { isBrandAgentEmail } from '@/lib/brand/agent-emails'
import { namesTaskLists, splitByTaskLists } from '@/lib/hidden-task-lists'
import { createLogger } from '@/lib/logger'

const log = createLogger('project-addresses')

/** Where in Astrid a part of a payload belongs. */
export type AddressPlace = { listIds: readonly string[] } | { taskId: string } | { channelId: string }

/** A list inside a task is judged by both, so each place knows what surrounds it. */
interface Context {
  place: AddressPlace
  around: Context | null
}

interface FoundAddress {
  context: Context
  email: string
  /** Null for an address standing in for a name: `authorName: author.name || author.email`. */
  personId: string | null
}

type Row = Record<string, unknown>

const LOOKS_LIKE_ADDRESS = /^[^\s@]+@[^\s@]+$/
const ADDRESS_IN_TEXT = /[^\s@<>()[\]"'`*,;:]+@[^\s@<>()[\]"'`*,;:]*[^\s@<>()[\]"'`*,;:.]/g
const NAME_KEY = /name$/i
/**
 * Names of things, not people: `logo@2x.png` and a list called `team@home` only look like addresses
 * (ADEV-1614). Things are listed rather than people, so a key nobody thought of is still hidden.
 */
const THING_NAME_KEY = /^(original|attachment|file|list|project)name$/i
/** A row under one of these keys is a thing, so its own `name` is too. */
const THING_ROW_KEYS = new Set(['list', 'lists', 'project', 'projects', 'boardStates', 'attachments', 'secureFiles'])
const UNNAMED = 'Someone'

function isRow(value: unknown): value is Row {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0

/** The lists a task-like row says it is on. A response's own `{ lists: [...] }` is not one: it has no id. */
function listsNamedBy(row: Row): string[] {
  const ids: string[] = []
  if (Array.isArray(row.listIds)) ids.push(...row.listIds.filter(isId))
  if (isId(row.id) && Array.isArray(row.lists)) {
    ids.push(...row.lists.flatMap(list => (isRow(list) && isId(list.id) ? [list.id] : [])))
  }
  if (isId(row.listId)) ids.push(row.listId)
  return ids
}

const isList = (row: Row): row is Row & { id: string } =>
  isId(row.id) && ('listMembers' in row || 'defaultAssigneeId' in row || 'privacy' in row)

function contextOf(row: Row, around: Context | null): Context | null {
  if (isList(row)) return { place: { listIds: [row.id] }, around }
  const listIds = listsNamedBy(row)
  // A comment read together with its task.
  if (listIds.length === 0 && isRow(row.task)) listIds.push(...listsNamedBy(row.task))
  if (listIds.length > 0) return { place: { listIds }, around: null }
  if (around) return around
  if (isId(row.taskId)) return { place: { taskId: row.taskId }, around: null }
  if (isId(row.channelId)) return { place: { channelId: row.channelId }, around: null }
  return null
}

/** An invitation also has an id and an address. Its address is the invitation, not a person's. */
const isPerson = (row: Row): boolean => isId(row.id) && !('listId' in row) && !('projectId' in row) && !('token' in row)

/**
 * A comment Astrid wrote about a change ("… created this task"). It names a person who has no name
 * by their address. What people write themselves is theirs, and is left alone.
 */
const isSystemComment = (row: Row): boolean => !isId(row.authorId) && !isRow(row.author) && !isId(row.authorName)

/**
 * Visit every address that belongs somewhere, always in the same order. `hides` answers whether to
 * take it out. Whatever is unchanged is returned as it came, never copied. `under` is the key that
 * holds `value`.
 */
function visit(value: unknown, around: Context | null, hides: (found: FoundAddress) => boolean, under = ''): unknown {
  if (Array.isArray(value)) {
    let copy: unknown[] | null = null
    value.forEach((item, index) => {
      const next = visit(item, around, hides, under)
      if (next !== item) (copy ??= [...value])[index] = next
    })
    return copy ?? value
  }
  if (!isRow(value)) return value

  const context = contextOf(value, around)
  const person = isPerson(value)
  const isThing = THING_ROW_KEYS.has(under) || isList(value)
  const isAgent = value.isAIAgent === true
  let copy: Row | null = null
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') {
      if (!context) continue
      if (key === 'content' && isSystemComment(value)) {
        const text = item.replace(ADDRESS_IN_TEXT, email =>
          !isBrandAgentEmail(email) && hides({ context, email, personId: null }) ? UNNAMED : email)
        if (text !== item) (copy ??= { ...value })[key] = text
        continue
      }
      const isAddress = key === 'email' && person
      if (isAgent || isBrandAgentEmail(item)) continue
      const namesPerson = NAME_KEY.test(key) && !THING_NAME_KEY.test(key) && !(isThing && key === 'name')
      if (!isAddress && !(namesPerson && LOOKS_LIKE_ADDRESS.test(item))) continue
      const personId = person && (isAddress || key === 'name') ? (value.id as string) : null
      if (!item || !hides({ context, email: item, personId })) continue
      copy ??= { ...value }
      if (isAddress) delete copy[key]
      else copy[key] = personId ? null : UNNAMED
      continue
    }
    const next = visit(item, context, hides, key)
    if (next !== item) (copy ??= { ...value })[key] = next
  }
  return copy ?? value
}

/** Every address in `value` that belongs to a list, task or channel. Empty means there is nothing to ask. */
export function findAddresses(value: unknown, place?: AddressPlace): FoundAddress[] {
  const found: FoundAddress[] = []
  visit(value, place ? { place, around: null } : null, address => {
    found.push(address)
    return false
  })
  return found
}

interface ListPeople {
  seats: Set<string>
  /** Null for a list in no project. */
  project: Set<string> | null
}

const placesOf = (context: Context): AddressPlace[] =>
  context.around ? [context.place, ...placesOf(context.around)] : [context.place]

const placeKey = (place: AddressPlace): string =>
  'listIds' in place ? '' : 'taskId' in place ? `task:${place.taskId}` : `channel:${place.channelId}`

/** The lists of each place, and the people on them. */
async function readPeople(found: FoundAddress[]) {
  // Loaded when first needed, so the live-event sender does not pull Prisma into everything using it.
  const { getPrisma8 } = await import('@/lib/prisma8')
  const { orm: { public: models } } = await getPrisma8()
  const places = found.flatMap(({ context }) => placesOf(context))
  const taskIds = [...new Set(places.flatMap(place => ('taskId' in place ? [place.taskId] : [])))]
  const channelIds = [...new Set(places.flatMap(place => ('channelId' in place ? [place.channelId] : [])))]
  const [tasks, channels] = await Promise.all([
    taskIds.length > 0
      ? models.Task.where(task => task.id.in(taskIds)).select('id').include('lists', lists => lists.select('id')).all()
      : [],
    channelIds.length > 0
      ? models.ChatChannel.where(channel => channel.id.in(channelIds)).select('id', 'listId').all()
      : [],
  ])
  const listsOfPlace = new Map<string, string[]>([
    ...tasks.map(task => [`task:${task.id}`, task.lists.map(list => list.id)] as const),
    ...channels.map(channel => [`channel:${channel.id}`, channel.listId ? [channel.listId] : []] as const),
  ])
  const listIdsOf = (place: AddressPlace) =>
    'listIds' in place ? place.listIds : listsOfPlace.get(placeKey(place)) ?? []

  const allIds = [...new Set(places.flatMap(listIdsOf))]
  const lists = new Map<string, ListPeople>()
  const withPeople = (ids: string[]) => models.TaskList
    .where(list => list.id.in(ids))
    .select('id', 'ownerId')
    .include('listMembers', members => members.select('userId'))
    .include('project', project => project
      .select('ownerId')
      .include('members', members => members.select('userId')))
  const keep = (rows: Awaited<ReturnType<ReturnType<typeof withPeople>['all']>>) => {
    for (const row of rows) {
      lists.set(row.id, {
        seats: new Set([row.ownerId, ...row.listMembers.map(member => member.userId)]),
        project: row.project ? new Set([row.project.ownerId, ...row.project.members.map(member => member.userId)]) : null,
      })
    }
  }
  // Most lists are in no project, and then there is nothing to hide and nothing more to read.
  if (allIds.length > 0) keep(await withPeople(allIds).where(list => list.projectId.isNotNull()).all())
  const others = allIds.filter(id => !lists.has(id))
  if (lists.size > 0 && others.length > 0) keep(await withPeople(others).all())

  // Whose the addresses are that stand in for a name.
  const personByEmail = new Map(found.flatMap(({ email, personId }) => (personId ? [[email, personId] as const] : [])))
  const unknown = [...new Set(found.flatMap(({ email }) => (personByEmail.has(email) ? [] : [email])))]
  if (lists.size > 0 && unknown.length > 0) {
    for (const user of await models.User.where(user => user.email.in(unknown)).select('id', 'email').all()) {
      personByEmail.set(user.email, user.id)
    }
  }
  return { lists, listIdsOf, personByEmail }
}

function mayShow(viewerId: string, personId: string | null, lists: ListPeople[]): boolean {
  if (lists.every(({ project }) => !project || project.has(viewerId))) return true
  if (!personId) return false
  return lists.some(({ seats, project }) => {
    const together = project?.has(viewerId) ?? false
    return (seats.has(personId) && (together || seats.has(viewerId))) || (together && project!.has(personId))
  })
}

const hasSeat = (userId: string) => ({ OR: [{ ownerId: userId }, { listMembers: { some: { userId } } }] })
const inProject = (userId: string) => ({ project: { OR: [{ ownerId: userId }, { members: { some: { userId } } }] } })

/**
 * Tasks on which every address shows to `viewerId`: each list is in no project, or in one of theirs.
 * This and {@link assigneeAddressWhere} are still Prisma 7 filters, for the task queries that use
 * them, and move when those do.
 */
export const everyAddressShowsWhere = (viewerId: string) => ({
  lists: { every: { OR: [{ projectId: null }, inProject(viewerId)] } },
})

/** More accounts than ever share an address by case. It only bounds an address typed as a pattern. */
const MAX_SAME_ADDRESS = 50

/**
 * Tasks assigned to `address`, of those that show it to `viewerId` (ADEV-1600). A filter on the
 * address alone would confirm a guessed one. This is `mayShow` as a query, so counts and pages agree
 * with it; tests/integration/postgres/guest-webhooks-and-filters-adev-1600.test.ts compares the two.
 */
export async function assigneeAddressWhere(viewerId: string, address: string) {
  const { getPrisma8 } = await import('@/lib/prisma8')
  const db = await getPrisma8()
  const matches = await db.orm.public.User
    .where(user => user.email.ilike(address))
    .select('id', 'email', 'isAIAgent')
    .limit(MAX_SAME_ADDRESS)
    .all()
  // ILIKE reads `%` and `_` as wildcards.
  const people = matches.filter(({ email }) => email.toLowerCase() === address.toLowerCase())
  const alwaysShown = people.filter(({ id, email, isAIAgent }) => id === viewerId || isAIAgent || isBrandAgentEmail(email))
  return {
    OR: [
      { assigneeId: { in: alwaysShown.map(({ id }) => id) } },
      ...people.filter(person => !alwaysShown.includes(person)).map(({ id }) => ({
        assigneeId: id,
        OR: [
          everyAddressShowsWhere(viewerId),
          { lists: { some: { AND: [hasSeat(id), { OR: [hasSeat(viewerId), inProject(viewerId)] }] } } },
          { lists: { some: { AND: [inProject(viewerId), inProject(id)] } } },
        ],
      })),
    ],
  }
}

const taskIdOf = (place?: AddressPlace): string | null => (place && 'taskId' in place ? place.taskId : null)

/** Would `splitByAddresses` have anything to look up? */
export const dependsOnReader = (value: unknown, place?: AddressPlace): boolean =>
  findAddresses(value, place).length > 0 || namesTaskLists(value, taskIdOf(place))

/**
 * The payload as each reader may see it: addresses, then the task's lists. Readers who see the same
 * thing share one copy, so a live event is sent once per group. If the lists cannot be read, only
 * the reader's own address stays.
 */
export async function splitByAddresses<T>(
  viewerIds: readonly string[],
  value: T,
  place?: AddressPlace,
): Promise<Array<{ viewerIds: string[]; value: T }>> {
  // Addresses first: whether one shows is judged by every list the task is on, the hidden ones too.
  const groups = await splitAddressesOnly(viewerIds, value, place)
  return (await Promise.all(groups.map(group => splitByTaskLists(group.viewerIds, group.value, taskIdOf(place))))).flat()
}

async function splitAddressesOnly<T>(
  viewerIds: readonly string[],
  value: T,
  place?: AddressPlace,
): Promise<Array<{ viewerIds: string[]; value: T }>> {
  const found = findAddresses(value, place)
  if (found.length === 0) return [{ viewerIds: [...viewerIds], value }]

  let people: Awaited<ReturnType<typeof readPeople>> | null = null
  try {
    people = await readPeople(found)
    if (people.lists.size === 0) return [{ viewerIds: [...viewerIds], value }]
  } catch (err) {
    log.error({ err }, 'Could not tell whose address may be shown, so none is')
  }

  const groups = new Map<string, { viewerIds: string[]; hidden: Set<number> }>()
  for (const viewerId of viewerIds) {
    const hidden = found.flatMap(({ context, email, personId: ownId }, index) => {
      const personId = ownId ?? people?.personByEmail.get(email) ?? null
      if (personId === viewerId) return []
      const shown = people !== null && placesOf(context).every(where =>
        mayShow(viewerId, personId, people.listIdsOf(where).flatMap(id => people.lists.get(id) ?? [])))
      return shown ? [] : [index]
    })
    const key = hidden.join()
    const group = groups.get(key)
    if (group) group.viewerIds.push(viewerId)
    else groups.set(key, { viewerIds: [viewerId], hidden: new Set(hidden) })
  }
  return [...groups.values()].map(({ viewerIds: readers, hidden }) => {
    let index = 0
    const root = place ? { place, around: null } : null
    return { viewerIds: readers, value: hidden.size > 0 ? (visit(value, root, () => hidden.has(index++)) as T) : value }
  })
}

/**
 * `value` as `viewerId` may see it. Call it on what a route is about to send. `place` says where the
 * payload belongs when it does not say so itself, such as a bare list of comments.
 */
export async function hideProjectAddresses<T>(viewerId: string, value: T, place?: AddressPlace): Promise<T> {
  return (await splitByAddresses([viewerId], value, place))[0].value
}
