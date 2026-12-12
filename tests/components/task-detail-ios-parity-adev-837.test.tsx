/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-837 — the task details panel follows iOS (UI convergence audit rows
 * D3, D4): a full-width description between dividers with no icon column,
 * and the title at row-title (19 medium) from the tokens. D1's order is
 * checked beside the field-order contract in tests/lib/task-detail-project-state.test.ts.
 */
import fs from 'fs'
import path from 'path'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TaskDetailDescriptionRow } from '@/components/task-detail/TaskDetailDescriptionRow'
import type { Task } from '@/types/task'

const css = () => fs.readFileSync(path.join(process.cwd(), 'styles/components.css'), 'utf-8')

function renderRow() {
  return render(
    <TaskDetailDescriptionRow
      task={{ id: 't1', description: 'Existing text' } as unknown as Task}
      readOnly={false}
      editingDescription={false}
      setEditingDescription={vi.fn()}
      tempDescription=""
      setTempDescription={vi.fn()}
      descriptionRef={{ current: null }}
      descriptionTextareaRef={{ current: null }}
      handleSaveDescription={vi.fn()}
      handleCancelDescription={vi.fn()}
    />
  )
}

describe('ADEV-837 D3: the description spans the pane', () => {
  it('renders as its own section with no icon column', () => {
    const { container } = renderRow()
    const section = screen.getByTestId('task-detail-description')
    expect(section.tagName).toBe('SECTION')
    expect(section.className).toBe('task-detail-description')
    // TaskFieldRow's icon column is a div labelled with the field name.
    expect(container.querySelector('div[aria-label]')).toBeNull()
    expect(screen.getByText('Existing text')).toBeTruthy()
  })

  it('draws a divider above and under from the border token', () => {
    expect(css()).toMatch(
      /\.task-detail-description \{[^}]*border-top: 1px solid rgb\(var\(--astrid-border\)\);\s*border-bottom: 1px solid rgb\(var\(--astrid-border\)\)/,
    )
  })
})

describe('ADEV-837 D4: the title reads row-title', () => {
  it('takes size and weight from the comfortable row-title tokens', () => {
    expect(css()).toMatch(
      /\.task-detail-title \{\s*font-size: var\(--astrid-type-comfortable-row-title-size\);\s*font-weight: var\(--astrid-type-comfortable-row-title-weight\)/,
    )
  })
})
