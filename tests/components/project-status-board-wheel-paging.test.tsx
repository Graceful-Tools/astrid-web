/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-436 — a horizontal swipe still pages the wide board and snaps to a column.
 *
 * The wheel listener was attached in an effect keyed on `isOneColumn` alone. The
 * board renders nothing until it has columns, so a board that mounted before its
 * project/lists arrived had no scroller to attach to, and the effect never ran
 * again once it appeared: left/right swipes did nothing.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { buildTaskList } from '../fixtures/domain'
import { render, fireEvent, screen } from '@testing-library/react'
import { ProjectStatusBoard } from '@/components/project-status-board'
import { ThemeProvider } from '@/contexts/theme-context'
import { SettingsProvider } from '@/contexts/settings-context'
import type { TaskList, User } from '@/types/task'

vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: () => true }),
}))
vi.mock('@/hooks/use-sse-subscription', () => ({ useSSESubscription: vi.fn() }))
vi.mock('@/hooks/use-coding-assignment-detector', () => ({ useCodingAssignmentDetector: vi.fn() }))
vi.mock('@/lib/reminder-manager', () => ({
  useReminders: vi.fn(() => ({ triggerManualReminder: vi.fn() })),
}))

const scrollTo = vi.fn()

beforeEach(() => {
  scrollTo.mockClear()
  ;(Element.prototype as unknown as { scrollTo: unknown }).scrollTo = scrollTo
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const owner = {
  id: 'user-1',
  email: 'owner@example.com',
  name: 'Owner',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
} as unknown as User

const projectId = 'project-1'
const domain: TaskList = buildTaskList({ owner, ownerId: owner.id, id: 'domain', name: 'Astrid Web', projectId, listType: 'regular' })

function board(lists: TaskList[]) {
  return (
    <ThemeProvider>
      <SettingsProvider>
        <ProjectStatusBoard
          allTasks={[]}
          lists={lists}
          selectedListId={domain.id}
          currentUser={owner}
          onUpdateTask={() => {}}
          onCreateTask={async () => null}
          isOneColumn={false}
        />
      </SettingsProvider>
    </ThemeProvider>
  )
}

describe('ADEV-436: a horizontal swipe pages the wide board', () => {
  it('pages when the board had columns from the start', () => {
    render(board([domain]))
    fireEvent.wheel(screen.getByTestId('project-status-board'), { deltaX: 120, deltaY: 0 })
    expect(scrollTo).toHaveBeenCalledTimes(1)
  })

  it('pages when the board only got its columns after mounting', () => {
    const { rerender } = render(board([]))
    expect(screen.queryByTestId('project-status-board')).toBeNull()
    rerender(board([domain]))
    fireEvent.wheel(screen.getByTestId('project-status-board'), { deltaX: 120, deltaY: 0 })
    expect(scrollTo).toHaveBeenCalledTimes(1)
  })
})
