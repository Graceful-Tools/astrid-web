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
import { act, render, screen } from '@testing-library/react'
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
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(NOW)
    reminderManager.clearAllReminders()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows a reminder for a task that was there before the host loaded', async () => {
    render(<LazyReminderHost currentUser={user} tasks={[task]} onTaskComplete={vi.fn()} onTaskUpdate={vi.fn()} />)
    // Let the host's import() settle and its effects schedule the reminder.
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(screen.queryByRole('dialog')).toBeNull()

    vi.setSystemTime(new Date(NOW.getTime() + 61_000))
    // The popover is a chunk of its own, so give its import() a turn too.
    await act(async () => {
      reminderManager.checkNow()
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(screen.getByRole('dialog').textContent).toBe('Water the plants')
  })

  it('no first-load module imports the reminder engine statically', () => {
    const engine = /^import\s[^;]*?from\s+['"][^'"]*(reminder-provider|reminder-manager|client-reminder-sync)['"]/m
    for (const file of ['components/TaskManager.tsx', 'components/TaskManagerView.tsx', 'components/TaskManager/lazy-panels.tsx']) {
      expect(engine.test(read(file)), file).toBe(false)
    }
    expect(/import\(["']\.\.\/reminder-provider["']\)/.test(read('components/TaskManager/lazy-panels.tsx'))).toBe(true)
  })
})
