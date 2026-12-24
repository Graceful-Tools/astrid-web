/**
 * ADEV-1188: task detail's time, repeat and list pickers draw astrid-core's rows.
 *
 * `dueDateOptions` is server-only, so the browser carries QUICK_TIMES; this pins it to core's answer.
 */
import { describe, expect, it } from 'vitest'
import { loadCoreRules } from '@/lib/core-rules/wasm'
import { QUICK_TIMES } from '@/lib/core-rules/quick-times'
import { listToggleRows, repeatRows } from '@/lib/core-rules/picker-rows'
import type { TaskList } from '@/types/task'

describe('ADEV-1188: picker rows come from astrid-core', () => {
  it('ADEV-1188: the quick times are the ones core answers in dueDateOptions', () => {
    const core = loadCoreRules()
    expect(core).not.toBeNull()
    const reply = JSON.parse(
      core!.runJson(JSON.stringify({ kind: 'dueDateOptions', now: '2026-12-24T12:00:00.000Z', timeZone: 'UTC' })),
    )
    expect(reply.ok).toBe(true)
    const times = reply.value.times as { titleKey: string; hour: number }[]
    expect(QUICK_TIMES.map(({ coreKey, hour }) => ({ titleKey: coreKey, hour }))).toEqual(
      times.map(({ titleKey, hour }) => ({ titleKey, hour })),
    )
  })

  it('ADEV-1188: repeat has six rows, one tinted, and an unknown value reads as one time only', () => {
    const rows = repeatRows('weekly')
    expect(rows.map(r => r.value)).toEqual(['never', 'daily', 'weekly', 'monthly', 'yearly', 'custom'])
    expect(rows.filter(r => r.isSelected).map(r => r.value)).toEqual(['weekly'])
    expect(repeatRows(null).find(r => r.isSelected)?.value).toBe('never')
  })

  it('ADEV-1188: lists shows every list with the task\'s own ticked, favourites first', () => {
    const lists = [
      { id: 'b', name: 'Work', color: '#111111' },
      { id: 'a', name: 'Home', color: '#222222' },
      { id: 'f', name: 'Zeta', color: '#333333', isFavorite: true },
      { id: 'v', name: 'Today', isVirtual: true },
    ] as unknown as TaskList[]
    const rows = listToggleRows(['b'], lists, '')
    expect(rows.map(r => r.id)).toEqual(['f', 'a', 'b'])
    expect(rows.filter(r => r.isSelected).map(r => r.id)).toEqual(['b'])
    expect(listToggleRows([], lists, 'OM').map(r => r.id)).toEqual(['a'])
  })
})
