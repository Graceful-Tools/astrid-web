/**
 * ADEV-747: "Ask for a decision" is a sub-option of the attachment control, not a
 * separate icon beside it (same as iOS). ADEV-757: which entries there are, and their order,
 * come from astrid-core's `commentAttachMenu` rule, asked through the browser door.
 */

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import path from 'node:path'
import { RichTextInput } from '@/components/shared/RichTextInput'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'

const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))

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

describe('RichTextInput attach menu (ADEV-747, ADEV-757)', () => {
  beforeEach(() => resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'commentAttachMenu' }))
  afterEach(() => resetBrowserCoreRulesForTests())

  it('draws no menu and no extra icon when there is no decision action', () => {
    renderInput()
    expect(screen.queryByTestId('attach-menu')).toBeNull()
    expect(screen.queryByTestId('ask-for-decision')).toBeNull()
  })

  it('puts the decision entry under the paperclip, not beside it', () => {
    const onAskForDecision = vi.fn()
    renderInput({ attachSurface: 'taskComment', onAskForDecision })

    // Closed: only the paperclip is on the bar.
    expect(screen.queryByTestId('ask-for-decision')).toBeNull()

    fireEvent.keyDown(screen.getByTestId('attach-menu'), { key: 'Enter' })
    expect(screen.getByTestId('attach-file')).toBeTruthy()

    fireEvent.click(screen.getByTestId('ask-for-decision'))
    expect(onAskForDecision).toHaveBeenCalledTimes(1)
  })

  it("lists the entries in the core's order: Ask for a decision, then Attach file, with the catalog's words", () => {
    renderInput({ attachSurface: 'taskComment', onAskForDecision: vi.fn() })
    fireEvent.keyDown(screen.getByTestId('attach-menu'), { key: 'Enter' })
    const items = screen.getAllByRole('menuitem')
    expect(items.map(el => el.getAttribute('data-testid'))).toEqual(['ask-for-decision', 'attach-file'])
    expect(items.map(el => el.textContent)).toEqual(['Ask for a decision', 'Attach file'])
  })

  it('ADEV-871: on a touch device the paperclip opens the picker directly and the decision has its own button', () => {
    const original = window.matchMedia
    window.matchMedia = ((q: string) => ({
      matches: q === '(pointer: coarse)', media: q, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia
    try {
      const onAskForDecision = vi.fn()
      renderInput({ attachSurface: 'taskComment', onAskForDecision })
      expect(screen.queryByTestId('attach-menu')).toBeNull()
      expect(screen.getByTestId('attach-file')).toBeTruthy()
      fireEvent.click(screen.getByTestId('ask-for-decision'))
      expect(onAskForDecision).toHaveBeenCalledTimes(1)
    } finally {
      window.matchMedia = original
    }
  })

  it('draws no decision entry in list chat, where the core has none', () => {
    renderInput({ attachSurface: 'listChat', onAskForDecision: vi.fn() })
    expect(screen.queryByTestId('attach-menu')).toBeNull()
  })

  it('falls back to the plain paperclip while the door has not answered', () => {
    resetBrowserCoreRulesForTests(null)
    renderInput({ attachSurface: 'taskComment', onAskForDecision: vi.fn() })
    expect(screen.queryByTestId('attach-menu')).toBeNull()
  })
})
