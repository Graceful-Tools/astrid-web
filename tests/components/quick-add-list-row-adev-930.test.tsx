/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-930: the quick-add sheet follows iOS ADEV-927 (astrid-core CONTRACTS D78): rows List, Who,
 * Priority, each with the task details' mark on the left. The List row is drawn only when the
 * composer offers one (a project with more than one list), and picking a list keeps the sheet open.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { PriorityAssigneePicker } from '@/components/priority-assignee-picker'
import { newTaskFallback } from '@/lib/project-view'
import type { TaskList } from '@/types/task'

vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({ t: (key: string) => key }),
}))

global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ users: [] }) }) as never

const web = { id: 'web', name: 'Astrid Web To-do', color: '#ef4444' } as TaskList
const ios = { id: 'ios', name: 'Astrid iOS To-do', color: '#3b82f6' } as TaskList

function openQuickAdd(listRow?: { choices: TaskList[]; selectedListId: string; onPick: (id: string) => void }) {
  const onClose = vi.fn()
  render(
    <PriorityAssigneePicker
      isOpen
      onClose={onClose}
      onSelect={vi.fn()}
      selectedPriority={0}
      selectedAssignee={null}
      availableUsers={[]}
      layout="quickAdd"
      listRow={listRow}
    />,
  )
  return { onClose }
}

/** The field marks, top to bottom, by their accessibility names. */
function rowOrder(): string[] {
  return ['lists.list', 'tasks.assignee', 'tasks.priority']
    .map(name => ({ name, el: screen.queryAllByLabelText(name).find(el => el.tagName === 'DIV') }))
    .filter(entry => entry.el)
    .sort((a, b) => (a.el!.compareDocumentPosition(b.el!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    .map(entry => entry.name)
}

describe('ADEV-930: the quick-add sheet', () => {
  it('draws List, Who, Priority in that order in a project', () => {
    openQuickAdd({ choices: [web, ios], selectedListId: 'web', onPick: vi.fn() })
    expect(rowOrder()).toEqual(['lists.list', 'tasks.assignee', 'tasks.priority'])
  })

  it('draws Who then Priority, and no List row, outside a project', () => {
    openQuickAdd()
    expect(rowOrder()).toEqual(['tasks.assignee', 'tasks.priority'])
    expect(screen.queryByTestId('quick-add-list-menu')).toBeNull()
  })

  it('offers no List row for one list', () => {
    openQuickAdd({ choices: [web], selectedListId: 'web', onPick: vi.fn() })
    expect(screen.queryByTestId('quick-add-list-menu')).toBeNull()
  })

  it('shows the list the task goes to, and a pick reports the list and keeps the sheet open', () => {
    const onPick = vi.fn()
    const { onClose } = openQuickAdd({ choices: [web, ios], selectedListId: 'web', onPick })
    const menu = screen.getByTestId('quick-add-list-menu')
    expect(menu.textContent).toContain('Astrid Web To-do')
    // Radix needs these in jsdom.
    Element.prototype.hasPointerCapture ??= () => false
    Element.prototype.scrollIntoView ??= () => {}
    menu.focus()
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    fireEvent.click(screen.getByRole('option', { name: 'Astrid iOS To-do' }))
    expect(onPick).toHaveBeenCalledWith('ios')
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('ADEV-930: before the core door loads', () => {
  it('honours a pick only while it is one of the project lists', () => {
    expect(newTaskFallback(['web', 'ios'], 'ios', 'web')).toEqual({ listId: 'ios', choices: ['web', 'ios'], offersPicker: true })
    expect(newTaskFallback(['web', 'ios'], 'gone', 'web').listId).toBe('web')
    expect(newTaskFallback(['web'], null, 'web').offersPicker).toBe(false)
  })
})
