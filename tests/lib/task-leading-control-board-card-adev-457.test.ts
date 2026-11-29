/**
 * ADEV-457: on a board card your own OPEN task wears your photo, like everyone
 * else's. Completed stays the checked box; list rows are unchanged.
 */
import { describe, it, expect } from 'vitest'
import { taskLeadingControlKind, leadingControlOpensOptions } from '@/lib/task-leading-control'

const ME = 'me'

describe('taskLeadingControlKind surface (ADEV-457)', () => {
  it('draws my open task as an avatar on a board card', () => {
    expect(taskLeadingControlKind({ assigneeId: ME, currentUserId: ME, surface: 'boardCard' })).toBe('avatar')
  })

  it('keeps my open task a checkbox on a list row (and when no surface is given)', () => {
    expect(taskLeadingControlKind({ assigneeId: ME, currentUserId: ME, surface: 'listRow' })).toBe('checkbox')
    expect(taskLeadingControlKind({ assigneeId: ME, currentUserId: ME })).toBe('checkbox')
  })

  it('keeps my completed task the checked box on a board card', () => {
    expect(taskLeadingControlKind({ assigneeId: ME, currentUserId: ME, completed: true, surface: 'boardCard' })).toBe('checkbox')
  })

  it('leaves other people and unassigned unchanged on a board card', () => {
    expect(taskLeadingControlKind({ assigneeId: 'other', currentUserId: ME, surface: 'boardCard' })).toBe('avatar')
    expect(taskLeadingControlKind({ assigneeId: null, currentUserId: ME, surface: 'boardCard' })).toBe('unassigned')
  })

  it('still opens the picker on tap for my avatar on a board card', () => {
    const kind = taskLeadingControlKind({ assigneeId: ME, currentUserId: ME, surface: 'boardCard' })
    expect(leadingControlOpensOptions({ onBoard: true, kind })).toBe(true)
  })
})
