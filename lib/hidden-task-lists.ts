/**
 * Which of a task's lists a reader is told about (ADEV-1623, row G4 of docs/specs/PROJECT_MEMBERSHIP.md).
 *
 * A task can be on several lists, and somebody on one of them can open it. They are told only about
 * the lists they could open themselves: what `GET /api/v1/lists/:id` would answer
 * (`listReadByIdWhere`), whether or not a project is involved. The others are left out whole: name,
 * id, colour, repository and people.
 *
 * Reads and live events get this from `hideProjectAddresses` / `splitByAddresses`
 * (lib/project-addresses.ts), which every route carrying a task already calls. Code that writes list
 * names into something else (an email, a webhook) asks {@link listsShownTo}.
 *
 * THE OTHER HALF: a client can send a task's whole `listIds` back, so an update keeps the lists its
 * caller was not shown (`services/task-updated-lists.ts`). Both ask {@link hiddenListIds}.
 *
 * An agent given work on a list without a seat there is the one exception: it can open none of the
 * task's lists, and whoever assigned it had a say on every one of them (`authorizeAssigneeChange`).
 * It is still told which lists the task is on, or it would lose its instructions.
 */
import { createLogger } from '@/lib/logger'
import { LIST_PEOPLE_SELECT, listPeopleIds } from '@/lib/list-people'
import { listReadByIdWhere } from '@/lib/list-permissions'
import { LIST_TYPE_LABEL } from '@/lib/list-flavors'

const log = createLogger('hidden-task-lists')

type Row = Record<string, unknown>

/** What Astrid writes when a task changes lists (lib/task-state-change-tracker.ts). A name can hold quotes. */
const LIST_IN_COMMENT = /\b(added this to|removed this from) list "(.*?)"(?=, |$)/gi

/**
 * Comments that are not Astrid's note of a list change. Search leaves those notes out for everybody:
 * finding a task by the words of one would confirm the name it hides, and the list may be long gone
 * from the task, so the lists it is on now cannot say who may know.
 */
export const NOT_A_LIST_CHANGE_COMMENT = {
  NOT: {
    authorId: null,
    OR: ['added this to list "', 'removed this from list "'].map(said => ({
      content: { contains: said, mode: 'insensitive' as const },
    })),
  },
}

function isRow(value: unknown): value is Row {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const idsOfRows = (rows: readonly unknown[]): string[] => rows.flatMap(row => (isRow(row) && isId(row.id) ? [row.id] : []))

/** The lists a row says it is on, by each of the ways a task or an event says it. */
function listsOn(row: Row): { lists: string[]; listIds: string[]; listId: string | null } {
  const isEvent = isId(row.taskId)
  return {
    // A response's own `{ lists: [...] }` is not a task: it has no id.
    lists: isId(row.id) && Array.isArray(row.lists) ? idsOfRows(row.lists) : [],
    listIds: Array.isArray(row.listIds) && (isId(row.id) || 'listNames' in row) ? row.listIds.filter(isId) : [],
    // The flat form (`enrichTaskForAgent`, `task_assigned`). A member or a channel also has a listId.
    listId: isId(row.listId) && 'listName' in row && (isEvent || (isId(row.id) && 'title' in row)) ? row.listId : null,
  }
}

const allOf = (on: ReturnType<typeof listsOn>): string[] => [...on.lists, ...on.listIds, ...(on.listId ? [on.listId] : [])]

/** A comment Astrid wrote has no author. What a person writes is theirs, and is left alone. */
const isSystemComment = (row: Row): boolean =>
  typeof row.content === 'string' && !isId(row.authorId) && !isRow(row.author) && !isId(row.authorName)

const namesAList = (row: Row): boolean => isSystemComment(row) && (row.content as string).search(LIST_IN_COMMENT) >= 0

interface Found {
  /** Every list named by a task, and the people the payload itself shows on it. */
  people: Map<string, Set<string>>
  /** The lists each task is said to be on, over the whole payload. */
  ofTask: Map<string, Set<string>>
  /** Tasks with a comment by Astrid that names a list. */
  commented: Set<string>
}

const taskIdOf = (row: Row, around: string | null): string | null =>
  isId(row.taskId) ? row.taskId : isId(row.id) && allOf(listsOn(row)).length > 0 ? row.id : around

function find(value: unknown, around: string | null, found: Found): void {
  if (Array.isArray(value)) return value.forEach(item => find(item, around, found))
  if (!isRow(value)) return
  const ids = allOf(listsOn(value))
  const taskId = taskIdOf(value, around)
  for (const id of ids) {
    if (!found.people.has(id)) found.people.set(id, new Set())
    if (taskId) found.ofTask.set(taskId, (found.ofTask.get(taskId) ?? new Set()).add(id))
  }
  if (ids.length > 0 && Array.isArray(value.lists)) {
    for (const list of value.lists) {
      if (!isRow(list) || !isId(list.id)) continue
      const members = Array.isArray(list.listMembers) ? list.listMembers.filter(isRow) : []
      for (const person of [list.ownerId, ...members.map(member => member.userId)]) {
        if (isId(person)) found.people.get(list.id)!.add(person)
      }
    }
  }
  if (taskId && namesAList(value)) found.commented.add(taskId)
  for (const item of Object.values(value)) if (typeof item === 'object') find(item, taskId, found)
}

/** Does the payload say which lists a task is on? If not there is nothing to ask. */
export function namesTaskLists(value: unknown, taskId: string | null = null): boolean {
  const found: Found = { people: new Map(), ofTask: new Map(), commented: new Set() }
  find(value, taskId, found)
  return found.people.size > 0 || found.commented.size > 0
}

/**
 * For each reader, which of these lists they cannot open. `known` are people already seen to be on a
 * list, who need no lookup. A list that is gone counts as hidden.
 */
export async function hiddenListIds(
  viewerIds: readonly string[],
  listIds: readonly string[],
  known: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): Promise<Map<string, Set<string>>> {
  const hidden = new Map(viewerIds.map(viewerId =>
    [viewerId, new Set(listIds.filter(id => !known.get(id)?.has(viewerId)))] as const))
  const asked = [...new Set([...hidden.values()].flatMap(ids => [...ids]))]
  if (asked.length === 0) return hidden

  // Loaded when first needed, so the live-event sender does not pull Prisma into everything using it.
  const { prisma } = await import('@/lib/prisma')
  const lists = await prisma.taskList.findMany({
    where: { id: { in: asked } },
    select: { id: true, privacy: true, listType: true, ...LIST_PEOPLE_SELECT },
  })
  for (const list of lists) for (const person of listPeopleIds(list)) hidden.get(person)?.delete(list.id)

  // Somebody not on a list can still open it when it is public, a board's old status list or a
  // shared GitHub label. The read rule decides those.
  const opensToOthers = lists
    .filter(list => list.privacy === 'PUBLIC' || list.listType === 'status' || list.listType === LIST_TYPE_LABEL)
    .map(list => list.id)
  if (opensToOthers.length === 0) return hidden
  const { getVisiblePublicWhere } = await import('@/lib/public-list-org-access')
  await Promise.all([...hidden].map(async ([viewerId, ids]) => {
    const unsure = opensToOthers.filter(id => ids.has(id))
    if (unsure.length === 0) return
    const readable = await prisma.taskList.findMany({
      where: { AND: [{ id: { in: unsure } }, listReadByIdWhere(viewerId, await getVisiblePublicWhere(viewerId))] },
      select: { id: true },
    })
    for (const { id } of readable) ids.delete(id)
  }))
  return hidden
}

async function agentsAmong(userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const { prisma } = await import('@/lib/prisma')
  const agents = await prisma.user.findMany({ where: { id: { in: [...userIds] }, isAIAgent: true }, select: { id: true } })
  return new Set(agents.map(agent => agent.id))
}

/** One task's lists, as `readerId` may be told of them. */
export async function listsShownTo<L extends { id: string }>(readerId: string, lists: readonly L[]): Promise<L[]> {
  const [shown] = await listsShownToEach([{ readerId, lists }])
  return shown
}

/** The same for several tasks, in one lookup when they have one reader. */
export async function listsShownToEach<L extends { id: string }>(
  tasks: ReadonlyArray<{ readerId: string; lists: readonly L[] }>,
): Promise<L[][]> {
  const ids = [...new Set(tasks.flatMap(({ lists }) => lists.map(list => list.id)))]
  const hidden = await hiddenListIds([...new Set(tasks.map(({ readerId }) => readerId))], ids)
  const shown = tasks.map(({ readerId, lists }) => lists.filter(list => !hidden.get(readerId)!.has(list.id)))
  const agents = await agentsAmong(tasks.flatMap(({ readerId, lists }, i) => (lists.length > 0 && shown[i].length === 0 ? [readerId] : [])))
  return tasks.map(({ readerId, lists }, i) => (shown[i].length === 0 && agents.has(readerId) ? [...lists] : shown[i]))
}

/** The lists a task has ever been on, for the comments that name them. */
async function readListHistory(taskIds: readonly string[]) {
  if (taskIds.length === 0) return { ofTask: new Map<string, Set<string>>(), names: new Map<string, string>() }
  const { prisma } = await import('@/lib/prisma')
  const [tasks, events] = await Promise.all([
    prisma.task.findMany({ where: { id: { in: [...taskIds] } }, select: { id: true, lists: { select: { id: true } } } }),
    prisma.taskEvent.findMany({
      where: { taskId: { in: [...taskIds] }, kind: { in: ['list_added', 'list_removed'] } },
      select: { taskId: true, from: true, to: true },
    }),
  ])
  const ofTask = new Map(tasks.map(task => [task.id, new Set(task.lists.map(list => list.id))]))
  for (const event of events) {
    for (const id of [event.from, event.to]) if (isId(id)) ofTask.set(event.taskId, (ofTask.get(event.taskId) ?? new Set()).add(id))
  }
  const lists = await prisma.taskList.findMany({
    where: { id: { in: [...new Set([...ofTask.values()].flatMap(ids => [...ids]))] } },
    select: { id: true, name: true },
  })
  const names = new Map(lists.map(list => [list.id, list.name]))
  // A list that was deleted since has nobody left to keep it from.
  for (const ids of ofTask.values()) for (const id of ids) if (!names.has(id)) ids.delete(id)
  return { ofTask, names }
}

/** What one reader is not shown. */
interface Hidden {
  lists: ReadonlySet<string>
  /** Tasks whose comments are read for list names, with the names this reader may see. */
  commentNames: ReadonlyMap<string, ReadonlySet<string>>
}

/** The payload without them. Whatever is unchanged is returned as it came, never copied. */
function leaveOut(value: unknown, around: string | null, hidden: Hidden, ofTask: ReadonlyMap<string, ReadonlySet<string>>, isAgent: boolean): unknown {
  if (Array.isArray(value)) {
    let copy: unknown[] | null = null
    value.forEach((item, index) => {
      const next = leaveOut(item, around, hidden, ofTask, isAgent)
      if (next !== item) (copy ??= [...value])[index] = next
    })
    return copy ?? value
  }
  if (!isRow(value)) return value

  const taskId = taskIdOf(value, around)
  const on = listsOn(value)
  const every = [...((taskId && ofTask.get(taskId)) || allOf(on))]
  const givenToAgent = isAgent && every.every(id => hidden.lists.has(id))
  const isHidden = (id: unknown): boolean => !givenToAgent && isId(id) && hidden.lists.has(id)

  const changes: Row = {}
  if (on.lists.some(isHidden)) changes.lists = (value.lists as unknown[]).filter(list => !(isRow(list) && isHidden(list.id)))
  if (on.listIds.some(isHidden)) {
    const ids = value.listIds as unknown[]
    changes.listIds = ids.filter(id => !isHidden(id))
    // Names beside ids are in the same order (`taskListNames`).
    if (Array.isArray(value.listNames)) changes.listNames = value.listNames.filter((_name, index) => !isHidden(ids[index]))
  }
  if (isHidden(on.listId)) {
    for (const key of ['listId', 'listName', 'listDescription', 'projectGoals', 'githubRepositoryId']) if (key in value) changes[key] = null
  }
  const names = taskId ? hidden.commentNames.get(taskId) : undefined
  if (names && !givenToAgent && namesAList(value)) {
    changes.content = (value.content as string).replace(LIST_IN_COMMENT, (said: string, did: string, name: string) =>
      names.has(name) ? said : `${did} another list`)
  }

  let copy: Row | null = Object.keys(changes).length > 0 ? { ...value, ...changes } : null
  for (const [key, item] of Object.entries(copy ?? value)) {
    if (typeof item !== 'object' || item === null) continue
    const next = leaveOut(item, taskId, hidden, ofTask, isAgent)
    if (next !== item) (copy ??= { ...value })[key] = next
  }
  return copy ?? value
}

/**
 * The payload as each reader may see it, one copy for all who see the same. If the lists cannot be
 * read, a list is shown only to somebody the payload itself shows to be on it.
 */
export async function splitByTaskLists<T>(
  viewerIds: readonly string[],
  value: T,
  taskId: string | null = null,
): Promise<Array<{ viewerIds: string[]; value: T }>> {
  const found: Found = { people: new Map(), ofTask: new Map(), commented: new Set() }
  find(value, taskId, found)
  const whole = [{ viewerIds: [...viewerIds], value }]
  if (viewerIds.length === 0 || (found.people.size === 0 && found.commented.size === 0)) return whole

  const named = [...found.people.keys()]
  let history: Awaited<ReturnType<typeof readListHistory>> = { ofTask: new Map(), names: new Map() }
  let hidden: Map<string, Set<string>>
  let agents = new Set<string>()
  try {
    history = await readListHistory([...found.commented])
    hidden = await hiddenListIds(viewerIds, [...new Set([...named, ...history.names.keys()])], found.people)
    const seesNoneOfOne = viewerIds.filter(viewerId =>
      [...found.ofTask.values()].some(ids => [...ids].every(id => hidden.get(viewerId)!.has(id))))
    agents = await agentsAmong(seesNoneOfOne)
  } catch (err) {
    log.error({ err }, "Could not tell which lists may be named, so only the readers' own are")
    hidden = new Map(viewerIds.map(viewerId => [viewerId, new Set(named.filter(id => !found.people.get(id)!.has(viewerId)))]))
    history = { ofTask: new Map([...found.commented].map(id => [id, new Set<string>()])), names: new Map() }
    return group(true)
  }
  return group(false)

  function group(unread: boolean): Array<{ viewerIds: string[]; value: T }> {
    const groups = new Map<string, { viewerIds: string[]; hidden: Hidden; isAgent: boolean }>()
    for (const viewerId of viewerIds) {
      const lists = hidden.get(viewerId)!
      const commentNames = new Map<string, Set<string>>()
      for (const [task, ids] of history.ofTask) {
        const shown = [...ids].filter(id => !lists.has(id))
        if (unread || shown.length < ids.size) commentNames.set(task, new Set(shown.map(id => history.names.get(id)!)))
      }
      const isAgent = agents.has(viewerId)
      const key = JSON.stringify([[...lists].sort(), isAgent])
      const same = groups.get(key)
      if (same) same.viewerIds.push(viewerId)
      else groups.set(key, { viewerIds: [viewerId], hidden: { lists, commentNames }, isAgent })
    }
    return [...groups.values()].map(({ viewerIds: readers, hidden: unseen, isAgent }) => ({
      viewerIds: readers,
      value: unseen.lists.size > 0 || unseen.commentNames.size > 0
        ? (leaveOut(value, taskId, unseen, found.ofTask, isAgent) as T)
        : value,
    }))
  }
}

/** A live event's `listNames`, with the ids that say which reader may see each. Spread both. */
export function taskListNames(
  lists: ReadonlyArray<{ id: string; name?: string | null }> | null | undefined,
): { listNames: string[]; listIds: string[] } {
  const named = (lists ?? []).flatMap(({ id, name }) => (name ? [{ id, name }] : []))
  return { listNames: named.map(list => list.name), listIds: named.map(list => list.id) }
}
