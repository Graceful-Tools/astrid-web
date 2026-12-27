/**
 * @vitest-environment jsdom
 *
 * ADEV-1330: the install card left every page's first load. The listener stayed, so an early
 * `beforeinstallprompt` still brings the card up, and its buttons still work.
 */
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PWAInstallPrompt } from '@/components/pwa-install-prompt'

function offerInstall() {
  const event = Object.assign(new Event('beforeinstallprompt'), {
    prompt: vi.fn(async () => undefined),
    userChoice: Promise.resolve({ outcome: 'accepted', platform: 'web' }),
  })
  act(() => { window.dispatchEvent(event) })
  return event
}

describe('the install card (ADEV-1330)', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
  })

  it('draws nothing until the browser offers an install, then installs and goes away', async () => {
    const { container } = render(<PWAInstallPrompt />)
    expect(container).toBeEmptyDOMElement()

    const event = offerInstall()
    fireEvent.click(await screen.findByRole('button', { name: 'Install' }))
    expect(event.prompt).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  it('"Not now" keeps it away for the session', async () => {
    const { container } = render(<PWAInstallPrompt />)
    offerInstall()
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    expect(container).toBeEmptyDOMElement()

    offerInstall()
    expect(container).toBeEmptyDOMElement()
  })

  it('is not statically imported by the prompt every page loads', () => {
    const source = readFileSync('components/pwa-install-prompt.tsx', 'utf8')
    expect(source).toMatch(/import\('@\/components\/pwa-install-card'\)/)
    expect(source).not.toMatch(/^import\s[^;]*?from\s+['"]@\/components\/pwa-install-card['"]/m)
  })
})
