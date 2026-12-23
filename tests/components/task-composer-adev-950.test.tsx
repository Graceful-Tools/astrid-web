/**
 * ADEV-950: the composer draws core's answer. What the person may do here (the bar, Copy List, or
 * nothing), the prompt, whether the List row is offered and what follows a create all come from
 * the vendored `composer` rule, replayed through the browser door (the same fixture cases run in
 * tests/lib/core-rules-composer-adev-950.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'
import { TaskComposer } from '@/components/TaskComposer'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import * as composer from '@/lib/core-rules/composer-adapter'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import type { TaskList, User } from '@/types/task'

const core = loadCoreRulesFrom(join(process.cwd(), 'packages', 'astrid-rules'))
const me = { id: 'me', name: 'Me', email: 'me@example.com' } as User
const list = (over: Partial<TaskList>) => buildTaskList({ id: 'l1', name: 'Groceries', ownerId: 'owner', ...over })

beforeEach(() => {
  resetBrowserCoreRulesForTests(
    { runJson: core.runJson, answers: kind => kind === 'composer' || kind === 'quickAddDefaults' },
    { composer },
  )
})
afterEach(() => resetBrowserCoreRulesForTests())

const bar = () => screen.queryByRole('textbox')

describe('ADEV-950 the gate is core\'s', () => {
  it('offers the bar on a list the person owns', () => {
    const owned = list({ ownerId: 'me' })
    render(<TaskComposer context={{ surface: 'list', listId: owned.id }} layoutType="3-column" lists={[owned]} currentUser={me} onCreateTask={vi.fn()} />)
    expect(bar()).toBeTruthy()
  })

  it('offers Copy List, not the bar, on a read-only public list', () => {
    const pub = list({ privacy: 'PUBLIC', publicListType: 'read_only' })
    render(<TaskComposer context={{ surface: 'list', listId: pub.id }} layoutType="3-column" lists={[pub]} currentUser={me} onCreateTask={vi.fn()} />)
    expect(bar()).toBeNull()
    expect(screen.getByText('Copy List')).toBeTruthy()
  })

  it('a board column on a read-only public list offers nothing (RED before ADEV-946: it always drew the bar)', () => {
    const pub = list({ privacy: 'PUBLIC', publicListType: 'read_only' })
    const { container } = render(
      <TaskComposer context={{ surface: 'boardColumn', listId: pub.id, column: { kind: 'status', id: 'doing' } as never }} lists={[pub]} currentUser={me} onCreateTask={vi.fn()} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('a surface with no known list (My Tasks) still composes: the server is the authority', () => {
    render(<TaskComposer context={{ surface: 'list', listId: 'my-tasks' }} layoutType="3-column" lists={[]} currentUser={me} onCreateTask={vi.fn()} />)
    expect(bar()).toBeTruthy()
  })

  it('draws the plain bar before the door has loaded', () => {
    resetBrowserCoreRulesForTests(null)
    const pub = list({ privacy: 'PUBLIC', publicListType: 'read_only' })
    render(<TaskComposer context={{ surface: 'list', listId: pub.id }} lists={[pub]} currentUser={me} onCreateTask={vi.fn()} />)
    expect(bar()?.getAttribute('placeholder')).toBe('Add a task...')
  })
})

describe('ADEV-950 the prompt is core\'s', () => {
  const owned = list({ ownerId: 'me', name: 'Work' })
  const placeholder = (layoutType: '1-column' | '2-column' | '3-column', slot?: 'top' | 'bottom') => {
    render(<TaskComposer context={{ surface: 'list', listId: owned.id }} slot={slot} layoutType={layoutType} lists={[owned]} currentUser={me} onCreateTask={vi.fn()} />)
    return bar()?.getAttribute('placeholder')
  }

  it('the phone\'s bar says "Add a task..."', () => {
    expect(placeholder('1-column')).toBe('Add a task...')
  })

  it('a tablet list says "Add a task..." (ADEV-1157: it stands at the foot of the column)', () => {
    expect(placeholder('2-column', 'bottom')).toBe('Add a task...')
  })

  it('a three-column list names the list', () => {
    expect(placeholder('3-column')).toBe('Add a task to Work')
  })
})

describe('ADEV-1157 the place is core\'s', () => {
  const owned = list({ ownerId: 'me', name: 'Work' })
  const mount = (layoutType: '1-column' | '2-column' | '3-column', slot: 'top' | 'bottom') =>
    render(<TaskComposer context={{ surface: 'list', listId: owned.id }} slot={slot} layoutType={layoutType} lists={[owned]} currentUser={me} onCreateTask={vi.fn()} />)

  it('a tablet list draws in the bottom slot, in the flow, and not in the top one', () => {
    const top = mount('2-column', 'top')
    expect(top.container).toBeEmptyDOMElement()
    top.unmount()
    const { container } = mount('2-column', 'bottom')
    expect(bar()).toBeTruthy()
    expect(container.querySelector('.fixed')).toBeNull()
  })

  it('a desktop list stays on top and the phone stays pinned', () => {
    const bottom = mount('3-column', 'bottom')
    expect(bottom.container).toBeEmptyDOMElement()
    bottom.unmount()
    mount('3-column', 'top')
    expect(bar()).toBeTruthy()
  })
})

describe('ADEV-950 what follows a create is core\'s', () => {
  const lists = [list({ ownerId: 'me', id: 'a', name: 'Work' })]

  async function createFromButton(surface: 'list' | 'boardColumn') {
    const onCreateTask = vi.fn(async () => 'new')
    render(
      <TaskComposer
        context={{ surface, listId: 'a', ...(surface === 'boardColumn' ? { column: { kind: 'status', id: 'doing' } as never } : {}) }}
        layoutType="3-column"
        lists={lists}
        currentUser={me}
        onCreateTask={onCreateTask}
      />,
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Ship it' } })
    fireEvent.click(screen.getByRole('button', { name: /add task/i }))
    await waitFor(() => expect(onCreateTask).toHaveBeenCalled())
    return onCreateTask.mock.calls[0] as unknown as [string, { navigateToDetail?: boolean }]
  }

  it('a list opens the new task', async () => {
    const [, options] = await createFromButton('list')
    expect(options.navigateToDetail).toBe(true)
  })

  it('a board column stays for the next one', async () => {
    const [, options] = await createFromButton('boardColumn')
    expect(options.navigateToDetail).toBe(false)
  })
})
