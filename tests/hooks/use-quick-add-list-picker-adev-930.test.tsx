/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-930: the status board's quick add offers the same List row as the flat board — one hook
 * (useQuickAddListPicker) answers both. Core is not loaded here, so this is the fallback path.
 */

import { describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useQuickAddListPicker } from '@/hooks/use-quick-add-list-picker'
import type { TaskList } from '@/types/task'

const web = { id: 'web', name: 'Web', projectId: 'p' } as TaskList
const ios = { id: 'ios', name: 'iOS', projectId: 'p' } as TaskList

function render(rowIds: string[], lists: TaskList[]) {
  return renderHook(() =>
    useQuickAddListPicker({ projectId: 'p', lists, savedListIds: null, rowIds, defaultListId: 'web' }),
  )
}

describe('ADEV-930: useQuickAddListPicker', () => {
  it('offers the project lists when there are several, and a pick changes the list', () => {
    const { result } = render(['web', 'ios'], [web, ios])
    expect(result.current.listPicker?.choices.map(list => list.id)).toEqual(['web', 'ios'])
    expect(result.current.listId).toBe('web')
    act(() => result.current.listPicker!.onPick('ios'))
    expect(result.current.listId).toBe('ios')
  })

  it('offers no picker for a one-list project', () => {
    const { result } = render(['web'], [web])
    expect(result.current.listPicker).toBeUndefined()
    expect(result.current.listId).toBe('web')
  })
})
