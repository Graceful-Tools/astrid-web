/**
 * The composer's questions to astrid-core (ADEV-950): the `composer` rule and `quickAddDefaults`.
 * It rides in the browser door's lazy load (./browser.ts, `browserComposerCore()`), like the
 * smart-parse adapter, so the list shape it builds costs the first load nothing. The callers are
 * in lib/composer-core.ts.
 */
import type { Task, TaskList } from '@/types/task'
import { coreAccessListFor } from './list-permissions-decider'

export type CoreComposerSurface = 'list' | 'boardColumn' | 'project' | 'projectBoardColumn' | 'share' | 'globalEntry'
export type CoreWidthClass = 'compact' | 'regular' | 'wide'

export interface ComposerRow {
  id: 'list' | 'who' | 'priority' | 'due'
  /** The `list` row's destinations, in core's order. */
  choices?: { id: string; name: string; color: string }[]
}

export interface CoreComposer {
  canAdd: boolean
  copyOnly: boolean
  placement: 'inline' | 'fixedBottom' | 'columnFooter'
  layout: 'oneColumn' | 'twoColumn' | 'threeColumn'
  placeholder: { key: string; listName: string | null }
  defaults: { listId: string | null; statusRole?: string; followsPickedList: boolean }
  rows: ComposerRow[]
  afterCreate: 'openTask' | 'stay'
}

/** Who owns a project and who is in it. */
export interface ComposerProject {
  id: string
  ownerId?: string | null
  members?: Array<{ userId: string; role?: string | null }> | null
}

export interface ComposerQuestion {
  surface: CoreComposerSurface
  /** The list the surface is on; absent on My Tasks and the other synthesised views. */
  list?: TaskList
  /** A project's lists (the destinations on offer). */
  lists?: TaskList[]
  /** The projects the browser has loaded: whoever is in one may add to its lists (ADEV-1526). */
  projects?: ReadonlyArray<ComposerProject>
  statusRole?: string
  userId?: string | null
  widthClass: CoreWidthClass
}

type RunJson = (request: string) => string

/**
 * A list as the composer rule reads it: the access fields `listAccess` takes, plus name, colour and
 * the id of its project, which core looks up in the question's `projects`.
 */
export function composerListFor(list: TaskList) {
  return {
    ...coreAccessListFor(list as never),
    id: list.id,
    name: list.name,
    ...(list.color ? { color: list.color } : {}),
    ...(list.projectId ? { projectId: list.projectId } : {}),
  }
}

/** The projects the question's lists are in, as core reads them. */
function composerProjectsFor({ list, lists = [], projects = [] }: ComposerQuestion) {
  const ids = new Set([list, ...lists].map(candidate => candidate?.projectId))
  return projects.filter(project => ids.has(project.id)).map(project => ({
    id: project.id,
    ownerId: project.ownerId ?? null,
    members: (project.members ?? []).map(member => ({ userId: member.userId, role: member.role ?? 'member' })),
  }))
}

function run<T>(runJson: RunJson, request: object): T | null {
  try {
    const reply = JSON.parse(runJson(JSON.stringify(request))) as { ok?: boolean; value?: T }
    return reply.ok === true && reply.value ? reply.value : null
  } catch {
    return null
  }
}

function isComposer(value: unknown): value is CoreComposer {
  const answer = value as Partial<CoreComposer> | null
  return Boolean(
    answer &&
      typeof answer.canAdd === 'boolean' &&
      typeof answer.copyOnly === 'boolean' &&
      typeof answer.placeholder?.key === 'string' &&
      Array.isArray(answer.rows) &&
      (answer.afterCreate === 'openTask' || answer.afterCreate === 'stay'),
  )
}

export function askComposerThroughCore(runJson: RunJson, question: ComposerQuestion): CoreComposer | null {
  const value = run<CoreComposer>(runJson, {
    kind: 'composer',
    surface: question.surface,
    ...(question.list ? { list: composerListFor(question.list) } : {}),
    ...(question.lists?.length ? { lists: question.lists.map(composerListFor) } : {}),
    projects: composerProjectsFor(question),
    ...(question.statusRole ? { statusRole: question.statusRole } : {}),
    viewer: question.userId ? { userId: question.userId } : {},
    widthClass: question.widthClass,
  })
  return isComposer(value) ? value : null
}

/**
 * Core's `copyOnly` (ADEV-1337): may this person only copy the task? `openList` is the list on
 * screen. It stands in for the task's own copy of that list, which the task list API sends without
 * `privacy`, so on its own it never reads as public. False when core cannot answer.
 */
export function askCopyOnlyThroughCore(runJson: RunJson, task: Task, userId: string, openList?: TaskList | null): boolean {
  const lists = (task.lists ?? []).filter(Boolean).map(list => (list.id === openList?.id ? openList : list))
  // A task in no public list is never copy-only, so most rows never ask.
  if (!lists.some(list => list.privacy === 'PUBLIC')) return false
  return run<boolean>(runJson, {
    kind: 'copyOnly',
    task: { id: task.id, listIds: lists.map(list => list.id), ...(task.creatorId ? { creatorId: task.creatorId } : {}) },
    lists: lists.map(composerListFor),
    userId,
  }) === true
}

export function askNewTaskDefaultsThroughCore(
  runJson: RunJson,
  list: TaskList | undefined,
  userId: string | undefined | null,
): { priority: number; assigneeId: string | null } | null {
  const value = run<{ priority?: number; assigneeId?: string | null }>(runJson, {
    kind: 'quickAddDefaults',
    ...(list
      ? {
          list: {
            id: list.id,
            name: list.name,
            ...(typeof list.defaultPriority === 'number' ? { defaultPriority: list.defaultPriority } : {}),
            ...(list.defaultAssigneeId ? { defaultAssigneeId: list.defaultAssigneeId } : {}),
          },
        }
      : {}),
    ...(userId ? { userId } : {}),
    now: new Date().toISOString(),
  })
  if (!value || typeof value.priority !== 'number') return null
  return { priority: value.priority, assigneeId: value.assigneeId ?? null }
}
