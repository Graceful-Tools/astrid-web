/**
 * ADEV-1494: the list route's first load does not carry the in-app reminder engine.
 *
 * ReminderProvider wrapped the whole task view, so its scheduler and service-worker sync sat in
 * every list route's first load although they draw nothing until a reminder fires. On 2026-12-29
 * `/[locale]/lists/[listId]` passed the 328 KiB ceiling and every web PR failed
 * `npm run check:bundle`. The host is now mounted beside the view and loaded on demand.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import type { Task, User } from '@/types/task'

vi.mock('@/lib/client-reminder-sync', () => ({
  useClientReminderSync: () => ({
    scheduleTaskReminders: vi.fn(),
    cancelTaskReminders: vi.fn(),
    updateTaskReminders: vi.fn(),
    syncAllReminders: vi.fn(),
  }),
}))
vi.mock('@/components/astrid-reminder-popover', () => ({
  AstridReminderPopover: ({ task }: { task: Task }) => <div role="dialog">{task.title}</div>,
}))

import { LazyReminderHost } from '@/components/TaskManager/lazy-panels'
import { reminderManager } from '@/lib/reminder-manager'

const NOW = new Date('2026-12-29T12:00:00Z')
const user = { id: 'me', email: 'me@example.com', name: 'Me' } as unknown as User
const task = {
  id: 'task-1',
  title: 'Water the plants',
  completed: false,
  assigneeId: 'me',
  reminderTime: new Date(NOW.getTime() + 60_000),
} as unknown as Task

const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8')

describe('ADEV-1494: in-app reminders load on demand', () => {
  beforeEach(() => {
    // Only the clock: the two import()s settle in real time, which waitFor and findBy poll for.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    reminderManager.clearAllReminders()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('shows a reminder for a task that was there before the host loaded', async () => {
    const schedule = vi.spyOn(reminderManager, 'updateTaskReminders')
    render(<LazyReminderHost currentUser={user} tasks={[task]} onTaskComplete={vi.fn()} onTaskUpdate={vi.fn()} />)
    // The host arrives by import(), then schedules the task it was given.
    await waitFor(() => expect(schedule).toHaveBeenCalledWith(task, 'me'))
    act(() => reminderManager.checkNow())
    expect(screen.queryByRole('dialog')).toBeNull()

    vi.setSystemTime(new Date(NOW.getTime() + 61_000))
    act(() => reminderManager.checkNow())
    expect((await screen.findByRole('dialog')).textContent).toBe('Water the plants')
  })

  it('no first-load module imports the reminder engine statically', () => {
    const engine = /^import\s[^;]*?from\s+['"][^'"]*(reminder-provider|reminder-manager|client-reminder-sync)['"]/m
    for (const file of ['components/TaskManager.tsx', 'components/TaskManagerView.tsx', 'components/TaskManager/lazy-panels.tsx']) {
      expect(engine.test(read(file)), file).toBe(false)
    }
    expect(/import\(["']\.\.\/reminder-provider["']\)/.test(read('components/TaskManager/lazy-panels.tsx'))).toBe(true)
  })
})
