/**
 * What the add-task composer shows and does on one surface, asked of astrid-core's `composer`
 * rule (ADEV-943; web adopts it in ADEV-950). The gate, placement, placeholder, option rows and
 * what follows a create were decided in four places on web and drifted from iOS; the core answers
 * them once, and web draws the answer. The new task's starting priority and assignee are core's
 * `quickAddDefaults`, asked for the list the composer's `defaults` names.
 *
 * Null before the browser door has loaded, when the build predates the rule, and when core cannot
 * answer: callers then draw the plain bar and leave the gate to the server.
 */
import { browserCoreRules } from '@/lib/core-rules/browser'
import { coreAccessListFor } from '@/lib/core-rules/list-permissions-decider'
import type { TaskList } from '@/types/task'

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
  placement: 'inline' | 'fixedBottom'
  layout: 'oneColumn' | 'twoColumn' | 'threeColumn'
  placeholder: { key: string; listName: string | null }
  defaults: { listId: string | null; statusRole?: string; followsPickedList: boolean }
  rows: ComposerRow[]
  afterCreate: 'openTask' | 'stay'
}

export interface ComposerQuestion {
  surface: CoreComposerSurface
  /** The list the surface is on; absent on My Tasks and the other synthesised views. */
  list?: TaskList
  /** A project's lists (the destinations on offer). */
  lists?: TaskList[]
  statusRole?: string
  userId?: string | null
  widthClass: CoreWidthClass
}

/** A list as the composer rule reads it: the access fields `listAccess` takes, plus name and colour. */
export function composerListFor(list: TaskList) {
  return {
    ...coreAccessListFor(list as never),
    id: list.id,
    name: list.name,
    ...(list.color ? { color: list.color } : {}),
  }
}

function run<T>(request: object, kind: string): T | null {
  const door = browserCoreRules()
  if (!door?.answers(kind)) return null
  try {
    const reply = JSON.parse(door.runJson(JSON.stringify(request))) as { ok?: boolean; value?: T }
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

export function askComposer(question: ComposerQuestion): CoreComposer | null {
  const value = run<CoreComposer>(
    {
      kind: 'composer',
      surface: question.surface,
      ...(question.list ? { list: composerListFor(question.list) } : {}),
      ...(question.lists?.length ? { lists: question.lists.map(composerListFor) } : {}),
      ...(question.statusRole ? { statusRole: question.statusRole } : {}),
      viewer: question.userId ? { userId: question.userId } : {},
      widthClass: question.widthClass,
    },
    'composer',
  )
  return isComposer(value) ? value : null
}

/**
 * What a new task starts as for this list, before the person picks anything: the checkbox on the
 * left of the bar shows it. `list` is absent on My Tasks (the viewer is the assignee). Null when
 * core cannot answer.
 */
export function askNewTaskDefaults(
  list: TaskList | undefined,
  userId: string | undefined | null,
): { priority: number; assigneeId: string | null } | null {
  const value = run<{ priority?: number; assigneeId?: string | null }>(
    {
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
    },
    'quickAddDefaults',
  )
  if (!value || typeof value.priority !== 'number') return null
  return { priority: value.priority, assigneeId: value.assigneeId ?? null }
}
