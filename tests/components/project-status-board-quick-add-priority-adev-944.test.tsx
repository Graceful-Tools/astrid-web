/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-944: the list board's column bar starts a card at the list's default priority.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'
import { ProjectStatusBoard } from '@/components/project-status-board'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import * as composer from '@/lib/core-rules/composer-adapter'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { setProjectViewCore } from '@/lib/project-view'
import type { User } from '@/types/task'

const core = loadCoreRulesFrom(join(process.cwd(), 'packages', 'astrid-rules'))
const me = { id: 'me', name: 'Me', email: 'me@example.com' } as User

beforeEach(() => {
  setProjectViewCore(core.runJson)
  resetBrowserCoreRulesForTests(
    { runJson: core.runJson, answers: kind => kind === 'composer' || kind === 'quickAddDefaults' },
    { composer },
  )
})
afterEach(() => {
  resetBrowserCoreRulesForTests()
  setProjectViewCore(null)
})

describe('ADEV-944 list board quick add default priority', () => {
  it.each([
    ['one list', 1],
    ['two lists', 2],
  ])('%s: a card added in a column carries the list priority', async (_name, count) => {
    const domain = buildTaskList({ id: 'domain', name: 'Astrid Web', ownerId: 'me', projectId: 'project-1', listType: 'regular', defaultPriority: 2 })
    const other = buildTaskList({ id: 'other', name: 'Other', ownerId: 'me', projectId: 'project-1', listType: 'regular' })
    const onCreateTask = vi.fn(async () => null)
    render(
      <ProjectStatusBoard
        allTasks={[]}
        lists={count === 1 ? [domain] : [domain, other]}
        selectedListId={domain.id}
        currentUser={me}
        onUpdateTask={() => {}}
        onCreateTask={onCreateTask}
      />,
    )
    const bar = within(screen.getByTestId('status-add-__virtual_inbox__'))
    fireEvent.change(bar.getByRole('textbox'), { target: { value: 'Ship it' } })
    fireEvent.click(bar.getByRole('button', { name: /add task/i }))
    await waitFor(() => expect(onCreateTask).toHaveBeenCalled())
    expect((onCreateTask.mock.calls[0] as unknown[])[1]).toMatchObject({ priority: 2 })
  })
})
