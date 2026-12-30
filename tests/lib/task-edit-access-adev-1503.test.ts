/**
 * ADEV-1503: the one answer to "may this person edit this task?" for task details and bulk actions.
 * Asked of the real astrid-core build (the shared vitest setup installs it).
 */
import { describe, expect, it } from 'vitest'
import { taskDetailPaneProps, type TaskDetailPaneDeps } from '@/components/TaskManager/task-detail-pane-props'
import { canUserEditTasks, taskEditAccess, withLoadedProject } from '@/lib/list-permissions'
import type { Task, TaskList, User } from '@/types/task'

const me = { id: 'me' }
const projects = [{ id: 'p1', ownerId: 'owner', members: [{ userId: 'me', role: 'member' }] }]
const list = (id: string, extra: Record<string, unknown> = {}) => ({ id, ownerId: 'owner', privacy: 'PRIVATE', listMembers: [] as Array<{ userId: string; role: string }>, ...extra })
const seat = (role: string) => ({ listMembers: [{ userId: 'me', role }] })

const lists = [
  list('project', { projectId: 'p1' }),
  list('member', seat('member')),
  list('viewer', seat('viewer')),
  list('copyOnly', { privacy: 'PUBLIC', publicListType: 'copy_only' }),
  list('collaborative', { privacy: 'PUBLIC', publicListType: 'collaborative' }),
]
/** As the API sends it: a task's own copy of its list names neither the project nor the privacy. */
const on = (ids: string[], extra: Record<string, unknown> = {}) =>
  ({ creatorId: 'owner', assigneeId: null, lists: ids.map(id => ({ id, ownerId: 'owner' })), ...extra })

describe('ADEV-1503 taskEditAccess', () => {
  const canEdit = taskEditAccess(me, lists, projects)

  it.each([
    ["a project's list, by a project member with no seat", on(['project']), true],
    ['a list they are a member of', on(['member']), true],
    ['a second list they are a member of', on(['viewer', 'member']), true],
    ['a list they may only view', on(['viewer']), false],
    // The server refuses these: a change names the task's lists, and a read-only seat may not use one.
    ['their own task on a list they may only view', on(['viewer'], { creatorId: 'me' }), false],
    ['a task assigned to them on a list they may only view', on(['viewer'], { assigneeId: 'me' }), false],
    ['a task on no list', on([]), true],
    ["someone else's task on a copy-only list", on(['copyOnly']), false],
    ['their own task on a copy-only list', on(['copyOnly'], { creatorId: 'me' }), false],
    ['a task assigned to them on a copy-only list', on(['copyOnly'], { assigneeId: 'me' }), false],
    ["someone else's task on a collaborative list", on(['collaborative']), false],
    ['their own task on a collaborative list', on(['collaborative'], { creatorId: 'me' }), true],
    ['a task assigned to them on a collaborative list', on(['collaborative'], { assigneeId: 'me' }), false],
    ['their own task on a list the browser does not hold', on(['elsewhere'], { creatorId: 'me' }), false],
  ])('%s', (_case, task, expected) => {
    expect(canEdit(task)).toBe(expected)
  })

  it('refuses the project member until their projects have loaded', () => {
    expect(taskEditAccess(me, lists, [])(on(['project']))).toBe(false)
  })

  it.each([['project', false], ['viewer', true]])('opens task details on the %s list with readOnly %s', (id, readOnly) => {
    const task = on([id]) as unknown as Task
    const props = taskDetailPaneProps({
      task, lists: lists as unknown as TaskList[], tasks: [task], finalFilteredTasks: [task], user: me as User, canEditTask: canEdit,
    } as unknown as TaskDetailPaneDeps)
    expect(props.readOnly).toBe(readOnly)
  })

  it("a project's list in the sidebar takes a drop from a project member", () => {
    expect(canUserEditTasks(me, lists[0])).toBe(false)
    expect(canUserEditTasks(me, withLoadedProject(lists[0], projects))).toBe(true)
    expect(canUserEditTasks(me, withLoadedProject(lists[2], projects))).toBe(false)
  })
})
