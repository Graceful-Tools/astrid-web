/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1178: on mobile web the settings detail pane is a full-screen overlay that
 * covers the header, and its only control was "open in new tab" — so the first tap
 * went to a full-screen tab and there was no way back to the settings list.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('@/components/Settings/settings-pages', () => ({
  SettingsPageContent: () => <div data-testid="page-content" />,
}))
vi.mock('@/hooks/usePanelArrowPosition', () => ({ usePanelArrowPosition: () => 0 }))

import SettingsDetailPanel from '@/components/Settings/SettingsDetailPanel'

describe('ADEV-1178 mobile settings detail panel', () => {
  it('shows a Back button that closes the pane, and no open-in-new-tab', () => {
    const onClose = vi.fn()
    render(<SettingsDetailPanel page="account" onNavigate={vi.fn()} onClose={onClose} mobile />)

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByTitle('Open in new tab')).toBeNull()
  })

  it('keeps open-in-new-tab on desktop', () => {
    render(<SettingsDetailPanel page="account" onNavigate={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByTitle('Open in new tab')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
  })
})
