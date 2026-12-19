/**
 * ADEV-944: a board column's quick add starts a card at the list's default priority, as the list
 * view's bar does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'
import { BoardColumnQuickAdd } from '@/components/board-column-quick-add'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import * as composer from '@/lib/core-rules/composer-adapter'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import type { User } from '@/types/task'

const core = loadCoreRulesFrom(join(process.cwd(), 'packages', 'astrid-rules'))
const me = { id: 'me', name: 'Me', email: 'me@example.com' } as User

beforeEach(() => {
  resetBrowserCoreRulesForTests(
    { runJson: core.runJson, answers: kind => kind === 'composer' || kind === 'quickAddDefaults' },
    { composer },
  )
})
afterEach(() => resetBrowserCoreRulesForTests())

describe('ADEV-944 board quick add default priority', () => {
  it('sends the list default priority from a board column', async () => {
    const list = buildTaskList({ id: 'a', name: 'Work', ownerId: 'me', defaultPriority: 2 })
    const onCreateTask = vi.fn(async () => 'new')
    render(
      <BoardColumnQuickAdd
        listId="a"
        lists={[list]}
        column={{ kind: 'status', id: 'doing' } as never}
        currentUser={me}
        onCreateTask={onCreateTask}
      />,
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Ship it' } })
    fireEvent.click(screen.getByRole('button', { name: /add task/i }))
    await waitFor(() => expect(onCreateTask).toHaveBeenCalled())
    expect((onCreateTask.mock.calls[0] as unknown[])[1]).toMatchObject({ priority: 2 })
  })

  it('sends the default priority when the project offers a List row', async () => {
    const a = buildTaskList({ id: 'a', name: 'Work', ownerId: 'me', defaultPriority: 2 })
    const b = buildTaskList({ id: 'b', name: 'Home', ownerId: 'me', defaultPriority: 3 })
    const onCreateTask = vi.fn(async () => 'new')
    render(
      <BoardColumnQuickAdd
        listId={undefined}
        lists={[a, b]}
        listPicker={{ choices: [a, b], onPick: vi.fn() }}
        column={{ kind: 'status', id: 'doing' } as never}
        currentUser={me}
        onCreateTask={onCreateTask}
      />,
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Ship it' } })
    fireEvent.click(screen.getByRole('button', { name: /add task/i }))
    await waitFor(() => expect(onCreateTask).toHaveBeenCalled())
    expect((onCreateTask.mock.calls[0] as unknown[])[1]).toMatchObject({ priority: 2 })
  })
})
