/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1134 — phone and tablet Settings match the apps: compact grouped rows (one card per
 * section), the title shown once (in the header, never in the hub body), rows filling the width.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('@/hooks/use-project-mode', () => ({ useProjectMode: () => true }))
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }))

import SettingsHub from '@/components/Settings/SettingsHub'

describe('ADEV-1134 Settings hub', () => {
  it('ADEV-1134: groups rows into section cards and does not repeat the page title', () => {
    const { container } = render(<SettingsHub onNavigate={() => {}} />)
    const sections = container.querySelectorAll('[data-settings-section]')
    expect(sections.length).toBeGreaterThan(1)
    expect(container.querySelector('h1')).toBeNull()
    // Every category row lives inside a section card, not its own card.
    const rows = container.querySelectorAll('[data-settings-page]:not([data-settings-page="_signout"])')
    rows.forEach((row) => expect(row.closest('[data-settings-section]')).not.toBeNull())
  })

  it('ADEV-1134: only the profile row carries a second line', () => {
    const { container } = render(<SettingsHub onNavigate={() => {}} />)
    const withSecondLine = Array.from(container.querySelectorAll('[data-settings-page]')).filter(
      (row) => row.querySelectorAll('span.block').length > 1,
    )
    expect(withSecondLine.map((r) => r.getAttribute('data-settings-page'))).toEqual(['account'])
  })

  it('ADEV-1134: rows fill the width and a press navigates', () => {
    const onNavigate = vi.fn()
    const { container } = render(<SettingsHub onNavigate={onNavigate} />)
    const root = container.querySelector('[data-settings-hub]') as HTMLElement
    expect(root.className).toContain('w-full')
    expect(root.className).not.toMatch(/max-w-/)
    fireEvent.click(container.querySelector('[data-settings-page="reminders"]') as HTMLElement)
    expect(onNavigate).toHaveBeenCalledWith('reminders')
    expect(screen.getByText('Features')).toBeTruthy()
  })
})
