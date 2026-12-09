import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EmailReminderService } from '@/lib/email-reminder-service'
import type { TaskReminderData } from '@/types/reminder'

// ADEV-742: mail clients restyle <h1>/<p> and ignore class rules, so the title
// rendered black on the blue header. The colour must be inline and !important.
describe('ADEV-742 reminder email header text colour', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2030-11-01T00:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const data: TaskReminderData = {
    taskId: 'task-1',
    title: 'Test Task',
    listNames: ['Work'],
    dueDateTime: new Date('2030-12-01T15:00:00Z'),
    assigneeEmail: 'test@example.com',
    assigneeName: 'Test User',
    collaborators: [],
  }

  it('forces the title and due line to white inline', () => {
    const html = (new EmailReminderService() as any).getTaskReminderHtml(data) as string
    expect(html).toMatch(/<h1 class="task-title" style="[^"]*color:\s*white\s*!important/)
    expect(html).toMatch(/<p class="due-info" style="[^"]*color:\s*white\s*!important/)
  })
})
