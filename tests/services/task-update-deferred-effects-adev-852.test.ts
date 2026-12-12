/**
 * ADEV-852: a blocker in Testing counts as cleared.
 *
 * Since ADEV-783 landed work sits in Testing until a person moves it to Done. A task waiting on
 * it must wake when it reaches Testing, not a build cycle later when someone marks it Done.
 * On 2026-12-12 ADEV-846 stayed in Waiting behind ADEV-848, which was already in Testing.
 */
import { describe, expect, it } from 'vitest'
import { isBlockerCleared } from '@/lib/task-dependencies'
import { planTaskUpdatedJob } from '@/services/task-update-deferred-effects'

function plan(before: Record<string, unknown>, after: Record<string, unknown>) {
  return planTaskUpdatedJob({
    existingTask: { id: 't1', completed: false, statusRole: null, ...before },
    task: { id: 't1', completed: false, statusRole: null, ...after },
    actorId: 'u1',
    actorType: 'agent',
    events: [],
    editKey: 'k',
  })
}

describe('ADEV-852 isBlockerCleared', () => {
  it('counts a completed blocker and a blocker in Testing as cleared, and nothing else', () => {
    expect(isBlockerCleared({ completed: true, statusRole: null })).toBe(true)
    expect(isBlockerCleared({ completed: false, statusRole: 'testing' })).toBe(true)
    expect(isBlockerCleared({ completed: false, statusRole: ' Testing ' })).toBe(true)
    expect(isBlockerCleared({ completed: false, statusRole: 'doing' })).toBe(false)
    expect(isBlockerCleared({ completed: false, statusRole: 'ready' })).toBe(false)
    expect(isBlockerCleared({ completed: false, statusRole: null })).toBe(false)
    expect(isBlockerCleared(null)).toBe(false)
  })
})

describe('ADEV-852 a blocker moving into or out of Testing re-checks its dependents', () => {
  it('wakes the dependents when the blocker moves from Doing to Testing', () => {
    expect(plan({ statusRole: 'doing' }, { statusRole: 'testing' })?.dependents).toEqual({ blockerCompleted: true })
  })

  it('re-blocks them when the blocker leaves Testing for open work', () => {
    expect(plan({ statusRole: 'testing' }, { statusRole: 'doing' })?.dependents).toEqual({ blockerCompleted: false })
  })

  it('does nothing when Testing becomes Done: the blocker was already cleared', () => {
    expect(plan({ statusRole: 'testing' }, { statusRole: null, completed: true })?.dependents).toBeUndefined()
  })

  it('still wakes them on completion from an open lane, as before', () => {
    expect(plan({ statusRole: 'doing' }, { statusRole: null, completed: true })?.dependents).toEqual({ blockerCompleted: true })
  })
})
