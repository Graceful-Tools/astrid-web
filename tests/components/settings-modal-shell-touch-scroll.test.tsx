/**
 * ADEV-916 — the project/list settings modal would not scroll by touch on iPad.
 *
 * The body is the one scroller. It must pan vertically on touch and keep the
 * gesture to itself (no chaining to the page behind the overlay), and the card
 * must clip so the body, not the card, takes the overflow.
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SettingsModalShell } from '@/components/list-settings/SettingsModalShell'

describe('SettingsModalShell touch scrolling (ADEV-916)', () => {
  it.each(['modal', 'sheet'] as const)('%s body scrolls by touch and contains overscroll', variant => {
    render(
      <SettingsModalShell open onOpenChange={() => {}} header={<h2>Settings</h2>} variant={variant}>
        <p>body</p>
      </SettingsModalShell>
    )
    const body = screen.getByText('body').parentElement as HTMLElement
    expect(body.className).toContain('overflow-y-auto')
    expect(body.className).toContain('overscroll-contain')
    expect(body.className).toContain('touch-pan-y')
    expect(screen.getByTestId('settings-modal-card').className).toContain('overflow-hidden')
  })
})
