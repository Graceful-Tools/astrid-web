/**
 * What the add-task composer shows and does on one surface, asked of astrid-core's `composer`
 * rule (ADEV-943; web adopts it in ADEV-950). The gate, placement, placeholder, option rows and
 * what follows a create were decided in four places on web and drifted from iOS; the core answers
 * them once, and web draws the answer. The new task's starting priority and assignee are core's
 * `quickAddDefaults`.
 *
 * The questions are built by lib/core-rules/composer-adapter.ts, which rides in the browser
 * door's lazy load. Null before the door has loaded, when the build predates the rule, and when
 * core cannot answer: callers then draw the plain bar and leave the gate to the server.
 */
import { browserComposerCore, browserCoreRules } from '@/lib/core-rules/browser'
import type { ComposerQuestion, CoreComposer } from '@/lib/core-rules/composer-adapter'
import type { TaskList } from '@/types/task'

export type { ComposerQuestion, ComposerRow, CoreComposer, CoreComposerSurface, CoreWidthClass } from '@/lib/core-rules/composer-adapter'

export function askComposer(question: ComposerQuestion): CoreComposer | null {
  const door = browserCoreRules()
  const adapter = browserComposerCore()
  if (!door?.answers('composer') || !adapter) return null
  return adapter.askComposerThroughCore(door.runJson, question)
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
  const door = browserCoreRules()
  const adapter = browserComposerCore()
  if (!door?.answers('quickAddDefaults') || !adapter) return null
  return adapter.askNewTaskDefaultsThroughCore(door.runJson, list, userId)
}
