// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyIPadKeyboardViewport, heightAboveKeyboard, keyboardInsetFor, trackIPadKeyboardInset } from '@/lib/ipad-keyboard-viewport'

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

describe('ADEV-1177 iPad keyboard inset shrinks the shell instead of scrolling the page', () => {
  afterEach(() => vi.restoreAllMocks())

  it('is the part of the layout viewport the visual viewport no longer covers', () => {
    expect(keyboardInsetFor(1180, { height: 1180, offsetTop: 0 })).toBe(0)
    expect(keyboardInsetFor(1180, { height: 800, offsetTop: 0 })).toBe(380)
    expect(keyboardInsetFor(1180, { height: 800, offsetTop: 380 })).toBe(0)
  })

  it('publishes --keyboard-inset and returns the page to the top', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPAD_UA)
    const vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 })
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 1180, configurable: true })
    Object.defineProperty(window, 'scrollY', { value: 120, configurable: true })
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const stop = trackIPadKeyboardInset()!
    expect(document.documentElement.style.getPropertyValue('--keyboard-inset')).toBe('380px')
    expect(scrollTo).toHaveBeenCalledWith(0, 0)
    stop()
    expect(document.documentElement.style.getPropertyValue('--keyboard-inset')).toBe('')
  })

  it('does nothing on an iPhone', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE_UA)
    expect(trackIPadKeyboardInset()).toBeNull()
  })
})

describe('ADEV-1670 iPad portrait: innerHeight loses the keyboard while the events fire', () => {
  const inset = () => document.documentElement.style.getPropertyValue('--keyboard-inset')
  const setInnerHeight = (value: number) => Object.defineProperty(window, 'innerHeight', { value, configurable: true })

  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(document.documentElement, 'clientHeight')
  })

  // The values ADEV-1671 recorded on an iPad Air simulator (iPadOS 27.2).
  it('still publishes the keyboard height, and keeps it once innerHeight returns', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPAD_UA)
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const vv = Object.assign(new EventTarget(), { height: 1128, offsetTop: 0 })
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 1128, configurable: true })
    setInnerHeight(1128)
    const stop = trackIPadKeyboardInset()!
    expect(inset()).toBe('0px')

    // iOS pans the page for the field, then the page is put back; innerHeight reads 811 for both.
    setInnerHeight(811)
    Object.assign(vv, { height: 811, offsetTop: 317 })
    vv.dispatchEvent(new Event('resize'))
    vv.offsetTop = 0
    vv.dispatchEvent(new Event('scroll'))
    expect(inset()).toBe('317px')
    expect(heightAboveKeyboard()).toBe(811)

    // innerHeight returns to full with no event to re-measure on.
    setInnerHeight(1128)
    expect(inset()).toBe('317px')
    expect(heightAboveKeyboard()).toBe(811)

    vv.height = 1128
    vv.dispatchEvent(new Event('resize'))
    expect(inset()).toBe('0px')
    expect(heightAboveKeyboard()).toBe(1128)
    stop()
  })
})

describe('ADEV-1201 focused panel field is scrolled into view once the keyboard inset lands', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('scrolls a focused field inside the details scroll area, and only that', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPAD_UA)
    const vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 })
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 1180, configurable: true })
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    document.body.innerHTML = '<div data-task-detail-scroll><input id="in"></div><input id="out">'
    const scrollIntoView = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    const stop = trackIPadKeyboardInset()!
    document.getElementById('out')!.focus()
    vv.dispatchEvent(new Event('resize'))
    expect(scrollIntoView).not.toHaveBeenCalled()
    document.getElementById('in')!.focus()
    vv.dispatchEvent(new Event('resize'))
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    stop()
  })
})
