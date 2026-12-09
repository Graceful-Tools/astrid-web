/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-705: the list's selection grows from one task to several. The hook keeps core's
 * `{ ids, anchor, focus }` beside the single `selectedTaskId` (which stays the focus, so the
 * detail pane is unchanged) and asks core for every gesture.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { useMemo, useState } from 'react'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { useBulkSelection } from '@/hooks/task-manager/useBulkSelection'

const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))
const DISPLAYED = ['a', 'b', 'c', 'd', 'e']

/** The controller's side of the contract: it owns the single `selectedTaskId`, which the hook follows. */
function useHarness(initialFocus: string, displayedIds: string[]) {
  const [focusId, setFocusId] = useState(initialFocus)
  const shown = useMemo(() => displayedIds.map(id => ({ id })), [displayedIds])
  return { focusId, setFocusId, ...useBulkSelection({ focusId, setFocusId, tasks: shown, filteredTasks: shown }) }
}

describe('ADEV-705 useBulkSelection', () => {
  beforeEach(() => resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'selection' || kind === 'selectionPlan' }))
  afterEach(() => resetBrowserCoreRulesForTests())

  it('follows the single selection while nobody extends it', () => {
    const { result } = renderHook(() => useHarness('b', DISPLAYED))
    expect(result.current.selectedIds).toEqual(['b'])
    act(() => result.current.setFocusId('d'))
    expect(result.current.selectedIds).toEqual(['d'])
    act(() => result.current.setFocusId(''))
    expect(result.current.selectedIds).toEqual([])
  })

  it('shift-click extends from the anchor and moves the focus', async () => {
    const { result } = renderHook(() => useHarness('b', DISPLAYED))
    let next: Awaited<ReturnType<typeof result.current.gesture>> = null
    await act(async () => { next = await result.current.gesture({ kind: 'extend', id: 'd' }) })
    expect(next).toMatchObject({ focus: 'd', ids: ['b', 'c', 'd'] })
    expect(result.current.focusId).toBe('d')
    expect(result.current.selectedIds).toEqual(['b', 'c', 'd'])
    expect(result.current.isMultiple).toBe(true)
  })

  it('ctrl-click toggles one task', async () => {
    const { result } = renderHook(() => useHarness('a', DISPLAYED))
    await act(async () => { await result.current.gesture({ kind: 'toggle', id: 'c' }) })
    expect(result.current.selectedIds).toEqual(['a', 'c'])
    await act(async () => { await result.current.gesture({ kind: 'toggle', id: 'a' }) })
    expect(result.current.selectedIds).toEqual(['c'])
  })

  it('escape returns to the focused task', async () => {
    const { result } = renderHook(() => useHarness('a', DISPLAYED))
    await act(async () => { await result.current.gesture({ kind: 'extend', id: 'c' }) })
    await act(async () => { await result.current.gesture({ kind: 'clear' }) })
    expect(result.current.selectedIds).toEqual(['c'])
    expect(result.current.isMultiple).toBe(false)
  })

  it('drops a task that leaves the view', async () => {
    const { result, rerender } = renderHook(({ shown }) => useHarness('a', shown), {
      initialProps: { shown: DISPLAYED },
    })
    await act(async () => { await result.current.gesture({ kind: 'extend', id: 'c' }) })
    expect(result.current.selectedIds).toEqual(['a', 'b', 'c'])
    rerender({ shown: ['a', 'c', 'd', 'e'] })
    await waitFor(() => expect(result.current.selectedIds).toEqual(['a', 'c']))
  })

  it('a changed single selection replaces the extended one', async () => {
    const { result } = renderHook(() => useHarness('a', DISPLAYED))
    await act(async () => { await result.current.gesture({ kind: 'extend', id: 'c' }) })
    act(() => result.current.setFocusId('e'))
    expect(result.current.selectedIds).toEqual(['e'])
  })

  it('keeps the single selection when core cannot answer', async () => {
    resetBrowserCoreRulesForTests(null)
    const { result } = renderHook(() => useHarness('a', DISPLAYED))
    let next: unknown = 'unset'
    await act(async () => { next = await result.current.gesture({ kind: 'extend', id: 'c' }) })
    expect(next).toBeNull()
    expect(result.current.selectedIds).toEqual(['a'])
  })
})
