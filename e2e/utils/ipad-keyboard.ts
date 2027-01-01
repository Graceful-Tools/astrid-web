import type { Page } from '@playwright/test'

export const IPAD_USER_AGENT =
  'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

/** How much of the screen the stand-in keyboard covers. */
export const KEYBOARD_HEIGHT = 420

/**
 * Playwright has no software keyboard, so a stand-in visualViewport shrinks by the keyboard's
 * height when a text field takes focus, the way iPadOS reports it, and the document is scrolled as
 * iOS does to reveal the field. The layout viewport (the root's clientHeight) does not change. In
 * portrait, innerHeight loses the keyboard's height while the events fire and gets it back with no
 * event, and the first event reports the page panned (measured on a simulator, ADEV-1671).
 */
export async function fakeIPadKeyboard(page: Page) {
  await page.addInitScript((height) => {
    const listeners: Record<string, Array<() => void>> = {}
    let keyboard = 0
    const innerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight')!
    const fullHeight = () => innerHeight.get!.call(window) as number
    const vv = {
      get height() { return fullHeight() - keyboard },
      get width() { return window.innerWidth },
      offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1,
      addEventListener(type: string, fn: () => void) { (listeners[type] ||= []).push(fn) },
      removeEventListener(type: string, fn: () => void) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn) },
    }
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
    document.addEventListener('focusin', (e) => {
      const tag = (e.target as HTMLElement).tagName
      if (tag !== 'INPUT' && tag !== 'TEXTAREA') return
      keyboard = height
      setTimeout(() => {
        // iOS also scrolls the document to bring the focused field above the keys.
        document.documentElement.scrollTop = 300
        const portrait = fullHeight() > window.innerWidth
        if (portrait) {
          Object.defineProperty(window, 'innerHeight', { get: () => vv.height, configurable: true })
          vv.offsetTop = keyboard
        }
        ;(listeners.resize || []).forEach((f) => f())
        vv.offsetTop = 0
        ;(listeners.scroll || []).forEach((f) => f())
        Object.defineProperty(window, 'innerHeight', innerHeight)
      }, 50)
    })
  }, KEYBOARD_HEIGHT)
}
