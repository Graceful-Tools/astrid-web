// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyIPadKeyboardViewport } from '@/lib/ipad-keyboard-viewport'

const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'

function setViewportMeta(content: string) {
  document.head.innerHTML = `<meta name="viewport" content="${content}">`
}
const content = () => document.querySelector('meta[name="viewport"]')!.getAttribute('content')

describe('ADEV-859 iPad keyboard overlays the page', () => {
  afterEach(() => vi.restoreAllMocks())

  it('switches resizes-content to overlays-content on iPad', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPAD_UA)
    setViewportMeta('width=device-width, initial-scale=1, interactive-widget=resizes-content')
    expect(applyIPadKeyboardViewport()).toBe(true)
    expect(content()).toBe('width=device-width, initial-scale=1, interactive-widget=overlays-content')
  })

  it('adds the directive when the meta has none', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPAD_UA)
    setViewportMeta('width=device-width')
    applyIPadKeyboardViewport()
    expect(content()).toBe('width=device-width, interactive-widget=overlays-content')
  })

  it('leaves an iPhone on resizes-content', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE_UA)
    setViewportMeta('width=device-width, interactive-widget=resizes-content')
    expect(applyIPadKeyboardViewport()).toBe(false)
    expect(content()).toContain('resizes-content')
  })
})
