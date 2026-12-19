/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-980 — tapping a phone board column's add input must not move the carousel
 * to another column (Inbox) while the keyboard opens and the page resizes.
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

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const owner = {
  id: 'user-1',
  email: 'owner@example.com',
  name: 'Owner',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
} as unknown as User
const domain: TaskList = buildTaskList({ owner, ownerId: owner.id, id: 'domain', name: 'Astrid Web', projectId: 'project-1', listType: 'regular' })

function renderBoard(isOneColumn: boolean) {
  return render(
    <ThemeProvider>
      <SettingsProvider>
        <ProjectStatusBoard
          allTasks={[]}
          lists={[domain]}
          selectedListId={domain.id}
          currentUser={owner}
          onUpdateTask={() => {}}
          onCreateTask={async () => null}
          isOneColumn={isOneColumn}
        />
      </SettingsProvider>
    </ThemeProvider>,
  )
}

function addInput(scroller: HTMLElement) {
  const input = scroller.querySelector('[data-testid^="status-add-"] textarea, [data-testid^="status-add-"] input')
  expect(input).toBeTruthy()
  return input as HTMLElement
}

describe('ADEV-980: the phone carousel stays on the tapped column', () => {
  it('puts the scroll position back when the keyboard resize moves it after the tap', () => {
    renderBoard(true)
    const scroller = screen.getByTestId('project-status-board')
    const input = addInput(scroller)

    scroller.scrollLeft = 1131
    fireEvent.focusIn(input)
    scroller.scrollLeft = 0 // the browser re-snaps onto another column
    fireEvent.scroll(scroller)

    expect(scroller.scrollLeft).toBe(1131)
  })

  it('does not fight a swipe once the keyboard has settled', () => {
    vi.useFakeTimers()
    renderBoard(true)
    const scroller = screen.getByTestId('project-status-board')
    const input = addInput(scroller)

    scroller.scrollLeft = 500
    fireEvent.focusIn(input)
    vi.advanceTimersByTime(2000)
    scroller.scrollLeft = 900
    fireEvent.scroll(scroller)

    expect(scroller.scrollLeft).toBe(900)
  })
})
