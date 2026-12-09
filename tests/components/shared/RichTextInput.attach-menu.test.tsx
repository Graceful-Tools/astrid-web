/**
 * ADEV-747: "Ask for a decision" is a sub-option of the attachment control, not a
 * separate icon beside it (same as iOS).
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { RichTextInput } from '@/components/shared/RichTextInput'

const renderInput = (props: Partial<React.ComponentProps<typeof RichTextInput>> = {}) =>
  render(
    <RichTextInput
      value=""
      onChange={vi.fn()}
      onSend={vi.fn()}
      currentUserId="user-1"
      enableAttachments
      uploadContext={{ taskId: 'task-1' }}
      {...props}
    />,
  )

describe('RichTextInput attach menu (ADEV-747)', () => {
  it('draws no menu and no extra icon when there are no extra items', () => {
    renderInput()
    expect(screen.queryByTestId('attach-menu')).toBeNull()
    expect(screen.queryByTestId('ask-for-decision')).toBeNull()
  })

  it('puts the extra item under the paperclip, not beside it', () => {
    const onSelect = vi.fn()
    renderInput({ attachMenuItems: [{ key: 'decision', label: 'Ask for a decision', onSelect, testId: 'ask-for-decision' }] })

    // Closed: only the paperclip is on the bar.
    expect(screen.queryByTestId('ask-for-decision')).toBeNull()

    fireEvent.keyDown(screen.getByTestId('attach-menu'), { key: 'Enter' })
    expect(screen.getByTestId('attach-file')).toBeTruthy()

    fireEvent.click(screen.getByTestId('ask-for-decision'))
    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  it('lists the extra item first, above Attach file, in the order iOS uses (ADEV-747)', () => {
    renderInput({ attachMenuItems: [{ key: 'decision', label: 'Ask for a decision', onSelect: vi.fn(), testId: 'ask-for-decision' }] })
    fireEvent.keyDown(screen.getByTestId('attach-menu'), { key: 'Enter' })
    const items = screen.getAllByRole('menuitem').map(el => el.getAttribute('data-testid'))
    expect(items).toEqual(['ask-for-decision', 'attach-file'])
  })
})
