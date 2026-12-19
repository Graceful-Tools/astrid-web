import { describe, it, expect } from 'vitest'
import { mapTaskDataForApi } from '@/lib/task-creation-utils'

// `applyListDefaults` and its tests went with ADEV-950: nothing called it, and what a new task
// starts as is core's `quickAddDefaults` (tests/lib/core-rules-composer-adev-950.test.ts).
describe('mapTaskDataForApi', () => {
  it('ADEV-297: keeps parentTaskId, so a subtask added in task detail is created under its parent', () => {
    const apiData = mapTaskDataForApi({
      title: 'Child',
      listIds: ['list-123'],
      parentTaskId: 'parent-1',
    })

    expect(apiData.parentTaskId).toBe('parent-1')
  })

  it('should send dueDateTime field with time preserved', () => {
    const testDate = new Date('2025-01-15T14:30:00')
    const taskData = {
      title: 'Test Task',
      dueDateTime: testDate,
      priority: 1,
      isPrivate: true,
      repeating: 'never' as const,
      listIds: ['list-123'],
    }

    const apiData = mapTaskDataForApi(taskData)

    // Should send dueDateTime (primary field for full datetime support)
    expect(apiData.dueDateTime).toBeDefined()
    expect(apiData.dueDateTime).toEqual(testDate.toISOString())

    // Verify time is preserved
    // `dueDateTime` on the API payload is an ISO string — the assertion two
    // lines up says so — so the `instanceof Date` branch was unreachable.
    const dueDateTime = new Date(apiData.dueDateTime!)
    expect(dueDateTime.getHours()).toBe(14)
    expect(dueDateTime.getMinutes()).toBe(30)
  })

  it('should send dueDateTime not dueDate or when', () => {
    const testDate = new Date('2025-01-15T14:30:00')
    const taskData = {
      title: 'Test Task',
      dueDateTime: testDate,
      priority: 1,
      isPrivate: true,
      repeating: 'never' as const,
      listIds: ['list-123'],
    }

    const apiData = mapTaskDataForApi(taskData)

    // API prefers dueDateTime for full datetime support
    expect(apiData).toHaveProperty('dueDateTime')
    expect(apiData).not.toHaveProperty('dueDate')
    expect(apiData).not.toHaveProperty('when')
  })

  it('should handle undefined when date', () => {
    const taskData = {
      title: 'Test Task',
      priority: 1,
      isPrivate: true,
      repeating: 'never' as const,
      listIds: ['list-123'],
    }

    const apiData = mapTaskDataForApi(taskData)

    expect(apiData.dueDateTime).toBeUndefined()
  })

  it('should map all task fields correctly', () => {
    const testDate = new Date('2025-01-15T14:30:00')
    const taskData = {
      title: 'Test Task',
      description: 'Test Description',
      dueDateTime: testDate,
      isAllDay: false,
      priority: 2,
      isPrivate: false,
      repeating: 'weekly' as const,
      listIds: ['list-123', 'list-456'],
      assigneeId: 'user-789',
    }

    const apiData = mapTaskDataForApi(taskData)

    expect(apiData).toEqual({
      title: 'Test Task',
      description: 'Test Description',
      dueDateTime: testDate.toISOString(), // dueDateTime field for full datetime support
      isAllDay: false,
      priority: 2,
      isPrivate: false,
      repeating: 'weekly',
      customRepeatingData: null,
      listIds: ['list-123', 'list-456'],
      assigneeId: 'user-789',
    })
  })
})
