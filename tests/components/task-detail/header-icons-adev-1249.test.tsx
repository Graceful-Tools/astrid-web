/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1249 — header icons were too small, and the task menu's "…" lay on its
 * side where iOS draws it upright. The trigger is a vertical ellipsis at 24 px.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { Task, User } from '@/types/task'

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: () => true }),
}))

import { TaskActionMenu } from '@/components/task-detail/TaskActionMenu'
import { SidebarToggleButton } from '@/components/TaskManager/Sidebar/SidebarToggleButton'

const user: User = { id: 'u1', email: 'u@example.com', name: 'U', createdAt: new Date() }

describe('header icons (ADEV-1249)', () => {
  it('draws the task menu as a vertical ellipsis at 24px', () => {
    render(
      <TaskActionMenu task={{ id: 't1', title: 'T', lists: [] } as unknown as Task} currentUser={user}
        reminderDebugMode={false} onTestReminder={vi.fn()} onCopy={vi.fn()} onShare={vi.fn()} onDelete={vi.fn()} />,
    )
    const icon = screen.getByRole('button').querySelector('svg')!
    expect(icon.getAttribute('class')).toContain('lucide-ellipsis-vertical')
    expect(icon.getAttribute('class')).toContain('w-6')
  })

  it('draws the panel toggle at 24px', () => {
    render(<SidebarToggleButton collapsed onToggle={vi.fn()} />)
    expect(screen.getByRole('button').querySelector('svg')!.getAttribute('class')).toContain('w-6')
  })
})
