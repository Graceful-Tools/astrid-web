/**
 * What an empty list or project says, and whether the add-task prompt stays (ADEV-952, web half
 * of ADEV-945).
 *
 * astrid-core decides it — the door's `emptyState` — shared with iOS and the Mac. The browser door
 * installs itself here once it has loaded (lib/core-rules/browser-board.ts). The table below
 * answers until then and whenever the core cannot answer;
 * tests/lib/core-rules-surface-header-adev-952.test.ts replays core's fixture through both.
 */

export type EmptySystemList = 'today' | 'myTasks' | 'assigned' | 'notInList' | 'public'

export interface EmptyStateInput {
  surface: 'list' | 'project'
  system?: EmptySystemList
  public?: boolean
  memberCount?: number
  featured?: boolean
  listCount?: number
  listName?: string
  canAdd?: boolean
  /** There are tasks here, and a filter or a search hides them all. Wins over every other line (ADEV-1518). */
  filtered?: boolean
}

export interface EmptyStateAnswer {
  messageKey: string
  listName?: string
  art: string
  showAddPrompt: boolean
}

type RunJson = (request: string) => string

/** Core's `empty.my_tasks` is web's `emptyState.myTasks`: the same words, snake case to camel. */
export function webKeyForEmptyMessage(messageKey: string): string {
  return /^empty\.[a-z_]+$/.test(messageKey)
    ? `emptyState.${messageKey.slice(6).replace(/_(\w)/g, (_, c: string) => c.toUpperCase())}`
    : 'emptyState.defaultNoName'
}

const SYSTEM_IDS = ['today', 'my-tasks', 'assigned', 'not-in-list', 'public']

/** Which of the system lists a selected list id is, if any (`my-tasks` is `myTasks`). */
export function emptySystemListFor(selectedListId: string | null | undefined): EmptySystemList | undefined {
  return selectedListId && SYSTEM_IDS.includes(selectedListId)
    ? (selectedListId.replace(/-(\w)/g, (_, c: string) => c.toUpperCase()) as EmptySystemList)
    : undefined
}

/** The lines that stay for somebody who may not add a task: they ask for none. */
const ASKS_FOR_NO_TASK = ['empty.filtered', 'empty.featured', 'empty.my_tasks', 'empty.not_in_list', 'empty.no_lists']

/** The fail-safe: what core answers, kept here for when it cannot be asked. */
export function emptyStateFallback(input: EmptyStateInput): EmptyStateAnswer {
  const { system, listName, memberCount = 0, listCount = 0 } = input
  const project = input.surface === 'project'
  const usual = input.filtered ? 'empty.filtered'
    : input.featured ? 'empty.featured'
    : system ? `empty.${system.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`)}`
    : project ? (listCount ? 'empty.project' : 'empty.no_lists')
    : input.public ? 'empty.public'
    : memberCount > 1 ? 'empty.shared'
    : memberCount ? 'empty.personal'
    : listName ? 'empty.default' : 'empty.default_no_name'
  const canAdd = input.canAdd ?? true
  // Nobody who may not add a task is asked for one (ADEV-1534).
  const messageKey = canAdd || ASKS_FOR_NO_TASK.includes(usual) ? usual : 'empty.read_only'
  return {
    messageKey,
    ...(messageKey === 'empty.default' ? { listName } : {}),
    art: 'astrid',
    showAddPrompt: canAdd &&!input.featured && !(project && !listCount),
  }
}

let door: RunJson | null = null

/** Ask `runJson` (the loaded browser door) from now on; null goes back to the table. */
export function setEmptyStateCore(runJson: RunJson | null): void {
  door = runJson
}

function askCore(input: EmptyStateInput): EmptyStateAnswer | undefined {
  if (!door) return undefined
  try {
    const reply = JSON.parse(door(JSON.stringify({ kind: 'emptyState', ...input }))) as { ok?: boolean; value?: EmptyStateAnswer }
    return reply.ok === true && reply.value?.messageKey?.startsWith('empty.') ? reply.value : undefined
  } catch {
    return undefined
  }
}

export function emptyStateAnswer(input: EmptyStateInput): EmptyStateAnswer {
  return askCore(input) ?? emptyStateFallback(input)
}
