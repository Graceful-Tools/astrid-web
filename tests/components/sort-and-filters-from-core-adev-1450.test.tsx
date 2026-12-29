/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1450 — a filter or a choice astrid-core adds is drawn and saved by a list's Sort & Filters
 * and a project's, in core's words, with no web change. The door here is the real build with one
 * filter and one choice added to its answer.
 */
import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskList, User } from '@/types/task'

vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => []),
  peekLoadedProjects: vi.fn(() => []),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  __clearLoadedProjectsCache: vi.fn(),
}))

// Radix Select cannot be opened in jsdom; a native <select> with the same values can be driven.
vi.mock('@/components/ui/select', async () => {
  const ReactModule = await import('react')
  type Props = { value?: string; onValueChange?: (value: string) => void; children?: React.ReactNode }
  const Ctx = ReactModule.createContext<Props>({})
  return {
    Select: (props: Props) => <Ctx.Provider value={props}>{props.children}</Ctx.Provider>,
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: Props) => {
      const select = ReactModule.useContext(Ctx)
      return <select value={select.value} onChange={event => select.onValueChange?.(event.target.value)}>{children}</select>
    },
    SelectItem: ({ value, children }: Props) => <option value={value}>{children}</option>,
  }
})

import { ListSortAndFilters } from '@/components/list-sort-and-filters'
import { ProjectSortAndFiltersPopover } from '@/components/projects/ProjectSortAndFiltersPopover'
import { loadCoreRules } from '@/lib/core-rules/wasm'
import { NO_SAVED_VIEW, setProjectViewCore } from '@/lib/project-view'

const me = { id: 'u1', name: 'Jo', email: 'jo@example.com' } as User
const list = { id: 'web', name: 'Web', owner: me, ownerId: 'u1', privacy: 'PRIVATE', listType: 'regular', filterCompletion: 'default' } as unknown as TaskList

const core = loadCoreRules()

/** `runJson` with a filter and a sort web has never heard of, titled with keys only core's catalog has. */
function newerCore(request: string): string {
  const reply = JSON.parse(core!.runJson(request))
  const groups = reply.value?.groups
  if (groups) {
    groups.splice(2, 0, {
      field: 'filterPrivacy',
      titleKey: 'lists.list_privacy',
      kind: 'single',
      picks: [
        { value: 'all', titleKey: 'lists.all', isSelected: true },
        { value: 'shared', titleKey: 'lists.privacy_shared', isSelected: false },
      ],
    })
    groups.at(-1).picks.push({ value: 'pending', titleKey: 'lists.pending', isSelected: false })
  }
  return JSON.stringify(reply)
}

const drawList = () => {
  const onUpdate = vi.fn()
  render(<ListSortAndFilters list={list} currentUser={me} onUpdate={onUpdate} />)
  return onUpdate
}
const drawProject = () => {
  const onChange = vi.fn()
  render(
    <ProjectSortAndFiltersPopover
      open
      onOpenChange={vi.fn()}
      view={{ ...NO_SAVED_VIEW, sortBy: 'list' }}
      onChange={onChange}
      projectLists={[list]}
      projectId="p1"
      currentUser={me}
    />,
  )
  return onChange
}

const rowIds = () =>
  screen.getAllByTestId(/-row$/).map(row => row.dataset.testid!.replace(/^project-/, '')).filter(id => !['favorite-row', 'saved-filter-row'].includes(id))
const pick = (row: HTMLElement, value: string) => fireEvent.change(within(row).getByRole('combobox'), { target: { value } })

beforeEach(() => setProjectViewCore(newerCore))
afterEach(() => setProjectViewCore(null))

describe('a filter core adds (ADEV-1450)', () => {
  it.each([
    ['a list', '', drawList],
    ['a project', 'project-', drawProject],
  ])('is on %s in core\'s words, and saves', async (_name, prefix, draw) => {
    const saved = draw()
    const row = await screen.findByTestId(`${prefix}filterPrivacy-row`)
    expect(within(row).getByText('List Privacy')).toBeInTheDocument()
    expect(within(row).getAllByRole('option').map(option => option.textContent)).toEqual(['All', 'Shared'])
    pick(row, 'shared')
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ filterPrivacy: 'shared' }))
  })

  it.each([
    ['a list', '', drawList],
    ['a project', 'project-', drawProject],
  ])('and a choice added to a row web knows is on %s', async (_name, prefix, draw) => {
    const saved = draw()
    const row = screen.getByTestId(`${prefix}sort-by-row`)
    await waitFor(() => expect(within(row).getByRole('option', { name: 'Pending' })).toBeInTheDocument())
    pick(row, 'pending')
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ sortBy: 'pending' }))
  })
})

describe('before core has loaded (ADEV-1450)', () => {
  it.each([
    ['a list', drawList],
    ['a project', drawProject],
  ])('%s keeps every row, and none moves when core answers', (_name, draw) => {
    setProjectViewCore(null)
    draw()
    const before = rowIds()
    expect(before.slice(0, 3)).toEqual(['sort-by-row', 'show-tasks-row', 'assignee-filter-row'])
    expect(before).toHaveLength(9)
    act(() => setProjectViewCore(core!.runJson))
    expect(rowIds()).toEqual(before)
  })
})
