/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-849 — the task details panel follows iOS (UI convergence audit rows
 * C8, D1): the comment composer is a floating card with a bordered field at
 * body size and a bare send glyph, and a subtask shows its parent between
 * the attachments and the subtasks.
 */
import fs from 'fs'
import path from 'path'
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TaskDetailParentRow } from '@/components/task-detail/TaskDetailParentRow'
import type { Task } from '@/types/task'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf-8')

const parent = { id: 'p1', title: 'Plan the trip', completed: false } as unknown as Task

describe('ADEV-849 D1: the parent row', () => {
  it('links a subtask back to its parent', () => {
    render(<TaskDetailParentRow task={{ id: 'c1', parentTaskId: 'p1' } as unknown as Task} tasks={[parent]} />)
    const link = screen.getByText('Plan the trip').closest('a')
    expect(link?.getAttribute('href')).toBe('/?task=p1')
  })

  it('renders nothing for a top-level task or an unseen parent', () => {
    const { container, rerender } = render(<TaskDetailParentRow task={{ id: 'c1' } as unknown as Task} tasks={[parent]} />)
    expect(container.firstChild).toBeNull()
    rerender(<TaskDetailParentRow task={{ id: 'c1', parentTaskId: 'gone' } as unknown as Task} tasks={[parent]} />)
    expect(container.firstChild).toBeNull()
  })

  it('sits between the attachments and the subtasks', () => {
    const pane = read('components/task-detail.tsx')
    const activity = pane.indexOf('<TaskActivitySection')
    const row = pane.indexOf('<TaskDetailParentRow')
    const subtasks = pane.indexOf('<TaskDetailSubtasksSection')
    expect(activity).toBeLessThan(row)
    expect(row).toBeLessThan(subtasks)
  })
})

describe('ADEV-849 C8: the composer card', () => {
  it('floats as a bordered card from the border token', () => {
    expect(read('styles/components.css')).toMatch(
      /\.composer-card \{[^}]*border-color: rgb\(var\(--astrid-border\)\);\s*border-radius: var\(--astrid-radius-xl\)/,
    )
  })

  it('draws its field at body size with a border', () => {
    expect(read('styles/components.css')).toMatch(
      /\.composer-field \{\s*font-size: var\(--astrid-type-comfortable-body-size\);[^}]*border-color: rgb\(var\(--astrid-input-border\)\)/,
    )
  })

  it('is what the task comment bar renders, with a bare send glyph', () => {
    expect(read('components/task-detail/CommentInputBar.tsx')).toMatch(/className="composer-card quick-add"/)
    expect(read('components/task-detail/CommentInputBar.tsx')).toMatch(/^\s+card$/m)
    expect(read('components/shared/RichTextInput.tsx')).toMatch(/rounded-full text-brand hover:text-brand-hover/)
  })
})

describe('ADEV-882: comment and message composers wear the add-task chrome', () => {
  it('the field uses the add-task field input tokens', () => {
    expect(read('styles/components.css')).toMatch(
      /\.composer-field \{[^}]*background-color: rgb\(var\(--astrid-input-bg\)\)/,
    )
  })

  it('the card takes its surface from the themed .quick-add rules, not a fixed fill', () => {
    expect(read('styles/components.css')).not.toMatch(/\.composer-card \{[^}]*background:/)
    expect(read('components/chat/ChatInput.tsx')).toMatch(/composer-card quick-add/)
    expect(read('components/chat/ChatInput.tsx')).toMatch(/^\s+card$/m)
  })
})
